import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { sourceDeletionKey } from "../../db/source-key.js";

export const deletionScope = z.object({
  before:z.string().datetime({offset:true}).refine(value => Date.parse(value) <= Date.now(), "截止时间不能在未来"),
  kinds:z.array(z.enum(["sources","reports","notifications","outbox"])).min(1).max(4)
    .transform(values => [...new Set(values)].sort())
}).strict();
type Scope = z.infer<typeof deletionScope>;
type Bundle = {chat_id:string;message_id:string;ids:string[]};
type Selection = {bundles:Bundle[];reports:string[];notifications:string[];outbox:string[]};
const tokenSchema = z.object({scope:deletionScope,digest:z.string(),expiresAt:z.number()}).strict();
const batchLimit = 500;
function conflict(message: string) { return Object.assign(new Error(message), {statusCode:409}); }
function sign(value: string, secret: string) {
  return createHmac("sha256",secret).update(value).digest("base64url");
}
function digest(selection: Selection, counts: unknown) {
  return createHash("sha256").update(JSON.stringify({selection,counts})).digest("hex");
}
async function selectData(client: PoolClient, scope: Scope) {
  const selection:Selection = {bundles:[],reports:[],notifications:[],outbox:[]};
  let protectedSources = 0;
  if (scope.kinds.includes("sources")) {
    const {rows} = await client.query(`WITH bundles AS (
      SELECT m.chat_id,m.message_id,array_agg(m.id ORDER BY m.id) AS ids,
        bool_or(m.received_at < $1) AS has_old,
        bool_and(m.received_at < $1 AND m.revision_at < $1
          AND EXISTS(SELECT 1 FROM pr_requests r WHERE r.event_id=m.id AND r.updated_at < $1
            AND (r.status='ignored' OR (r.status='identified' AND jsonb_array_length(r.refs)>0
              AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(r.refs) ref
                WHERE NOT EXISTS(SELECT 1 FROM pr_actions a WHERE a.event_id=m.id
                  AND a.owner=lower(ref->>'owner') AND a.repo=lower(ref->>'repo')
                  AND a.pr_number=(ref->>'number')::integer)))))
          AND NOT EXISTS(SELECT 1 FROM pr_actions a WHERE a.event_id=m.id
            AND (a.status NOT IN ('approved','already-approved','skipped','failed','dry-run')
              OR a.pr_state NOT IN ('closed','merged') OR a.updated_at >= $1
              OR a.processed_at >= $1 OR a.created_at >= $1))
          AND NOT EXISTS(SELECT 1 FROM outbox o WHERE o.payload->>'eventId'=m.id
            AND (o.sent_at IS NULL OR o.sent_at >= $1))
          AND NOT EXISTS(SELECT 1 FROM notifications n WHERE starts_with(n.key,'pr:'||m.id||':') AND n.status<>'sent')
          AND NOT EXISTS(SELECT 1 FROM proposals p WHERE p.event_id=m.id)
          AND NOT EXISTS(SELECT 1 FROM work_item_events e WHERE e.event_id=m.id)
        ) AS eligible
      FROM source_messages m GROUP BY m.chat_id,m.message_id
    ) SELECT
      (SELECT coalesce(jsonb_agg(b ORDER BY b.chat_id,b.message_id),'[]'::jsonb)
        FROM (SELECT chat_id,message_id,ids FROM bundles WHERE eligible
          ORDER BY chat_id,message_id LIMIT $2) b) AS selected,
      (SELECT count(*)::int FROM bundles WHERE has_old AND NOT eligible) AS protected`,
      [scope.before,batchLimit]);
    selection.bundles=rows[0].selected;
    protectedSources=rows[0].protected;
  }
  if (scope.kinds.includes("reports")) {
    selection.reports=(await client.query(`SELECT r.id::text FROM reports r
      WHERE r.created_at < $1 AND r.end_at < $1
        AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.key='report:'||r.id::text AND n.status<>'sent')
      ORDER BY r.id LIMIT $2`,[scope.before,batchLimit])).rows.map(row=>row.id);
  }
  if (scope.kinds.includes("notifications")) {
    selection.notifications=(await client.query(`SELECT id::text FROM notifications
      WHERE status='sent' AND created_at < $1 AND (text<>'' OR error<>'')
      ORDER BY id LIMIT $2`,[scope.before,batchLimit])).rows.map(row=>row.id);
  }
  const sourceIds=selection.bundles.flatMap(bundle=>bundle.ids);
  // Source dispatch receipts are deleted with their source to leave no dangling work.
  selection.outbox=(await client.query(`SELECT id::text FROM outbox WHERE sent_at IS NOT NULL
    AND job_name = ANY(ARRAY['pr.process','report.generate','notify.deliver'])
    AND ((payload->>'eventId'=ANY($1::text[]))
      OR ($2::boolean AND sent_at < $3 AND id IN (
        SELECT id FROM outbox WHERE sent_at < $3
          AND job_name = ANY(ARRAY['pr.process','report.generate','notify.deliver']) ORDER BY id LIMIT $4)))
    ORDER BY id`,[sourceIds,scope.kinds.includes("outbox"),scope.before,batchLimit])).rows.map(row=>row.id);
  const counts = {
    sources:sourceIds.length,
    sourceGroups:selection.bundles.length,
    requests:sourceIds.length ? (await client.query(
      "SELECT count(*)::int AS n FROM pr_requests WHERE event_id=ANY($1::text[])",[sourceIds])).rows[0].n as number : 0,
    actions:sourceIds.length ? (await client.query(
      "SELECT count(*)::int AS n FROM pr_actions WHERE event_id=ANY($1::text[])",[sourceIds])).rows[0].n as number : 0,
    reports:selection.reports.length,notifications:selection.notifications.length,outbox:selection.outbox.length
  };
  return {selection,counts,protectedSources};
}

export async function previewDeletion(pool: Pool, input: unknown, secret: string) {
  const scope=deletionScope.parse(input);
  const client=await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const {selection,counts,protectedSources}=await selectData(client,scope);
    await client.query("COMMIT");
    const expiresAt=Date.now()+10*60_000;
    const payload=Buffer.from(JSON.stringify({scope,digest:digest(selection,counts),expiresAt})).toString("base64url");
    return {scope,counts,protectedSources,batchLimit,expiresAt:new Date(expiresAt).toISOString(),
      token:`${payload}.${sign(payload,secret)}`};
  } catch (error) { await client.query("ROLLBACK");throw error; }
  finally {client.release();}
}

export async function deleteData(pool: Pool, input: unknown, secret: string) {
  const {token}=z.object({token:z.string().min(1).max(4096),confirmation:z.literal("删除")}).strict().parse(input);
  const [payload,signature,...extra]=token.split(".");
  const expected=Buffer.from(sign(payload,secret));
  const actual=Buffer.from(signature??"");
  if (extra.length || expected.length!==actual.length || !timingSafeEqual(expected,actual)) {
    throw conflict("删除预览无效，请重新预览。");
  }
  let parsed:z.infer<typeof tokenSchema>;
  try { parsed=tokenSchema.parse(JSON.parse(Buffer.from(payload,"base64url").toString())); }
  catch {throw conflict("删除预览无效，请重新预览。");}
  if (parsed.expiresAt <= Date.now()) throw conflict("删除预览已过期，请重新预览。");
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout='5s'");
    // The worker holds this lease throughout all its queue/listener activity.
    const lease=await client.query("SELECT pg_try_advisory_xact_lock(410162) AS acquired");
    if (!lease.rows[0].acquired) throw conflict("请先停止 worker，再执行手动删除；暂停助理仍会处理后台任务。");
    await client.query(`LOCK TABLE deleted_pr_sources,source_messages,pr_requests,pr_actions,
      outbox,reports,notifications,proposals,work_item_events IN SHARE ROW EXCLUSIVE MODE`);
    const {selection,counts,protectedSources}=await selectData(client,parsed.scope);
    if (digest(selection,counts)!==parsed.digest) throw conflict("数据已变化，请重新预览后确认删除。");
    const sourceIds=selection.bundles.flatMap(bundle=>bundle.ids);
    for (const bundle of selection.bundles) {
      await client.query("INSERT INTO deleted_pr_sources(source_key) VALUES($1) ON CONFLICT DO NOTHING",
        [sourceDeletionKey(bundle.chat_id,bundle.message_id)]);
    }
    await client.query("DELETE FROM pr_actions WHERE event_id=ANY($1::text[])",[sourceIds]);
    await client.query("DELETE FROM pr_requests WHERE event_id=ANY($1::text[])",[sourceIds]);
    await client.query("DELETE FROM outbox WHERE id=ANY($1::bigint[])",[selection.outbox]);
    await client.query("DELETE FROM source_messages WHERE id=ANY($1::text[])",[sourceIds]);
    await client.query("DELETE FROM reports WHERE id=ANY($1::bigint[])",[selection.reports]);
    // Keep the key and sent status: regenerating a notice must not resend it.
    await client.query("UPDATE notifications SET text='',error='' WHERE id=ANY($1::bigint[])",
      [selection.notifications]);
    await client.query("COMMIT");
    return {counts,protectedSources};
  } catch(error) {await client.query("ROLLBACK");throw error;}
  finally {client.release();}
}
