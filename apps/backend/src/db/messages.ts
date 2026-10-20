import type { Pool } from "pg";
import type { MessageEvent } from "@hou-ge/contracts";
import type { Config } from "../config/load.js";
import { extractRefs } from "../agents/pr-approval/rules.js";
import { sourceDeletionKey } from "./source-key.js";
export function sourceLockKey(chatId:string,messageId:string) {
  return JSON.stringify(["pr-source",chatId,messageId]);
}
function prLinks(content:string) {
  return extractRefs(content)
    .map(ref => `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`).join("\n");
}
export async function storeMessage(pool: Pool, config: Config, event: MessageEvent) {
  if (!config.feishu.chatIds.includes(event.chatId)) return false;
  const content = prLinks(event.content);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      [sourceLockKey(event.chatId,event.messageId)]);
    const deleted = await c.query("SELECT 1 FROM deleted_pr_sources WHERE source_key=$1",
      [sourceDeletionKey(event.chatId,event.messageId)]);
    if (deleted.rowCount) { await c.query("COMMIT"); return false; }
    if(event.metadataVersion===1){
      const latest=(await c.query(`SELECT id,content,created_at,revision_at,received_at,metadata_version FROM source_messages
        WHERE chat_id=$1 AND message_id=$2 ORDER BY revision_at DESC,received_at DESC,id DESC LIMIT 1`,
        [event.chatId,event.messageId])).rows[0];
      const revision=new Date(event.updatedAt??event.createdAt);
      if(latest){
        // Legacy rows may retain surrounding text. Compare the same link projection
        // before and after metadata upgrades without changing source/action identity.
        const sameContent=prLinks(latest.content)===content;
        const sameMinute=Math.floor(latest.created_at.getTime()/60_000)===Math.floor(new Date(event.createdAt).getTime()/60_000);
        if(latest.metadata_version===0 && sameMinute && sameContent && revision<=latest.received_at){
          await c.query(`UPDATE source_messages SET created_at=$2,revision_at=$3,metadata_version=1 WHERE id=$1`,
            [latest.id,event.createdAt,revision]);
          await c.query("COMMIT");return false;
        }
        if(latest.metadata_version===1 && (revision<latest.revision_at ||
            (revision.getTime()===latest.revision_at.getTime() && sameContent))){
          await c.query("COMMIT");return false;
        }
      }
    }
    if (!content) {
      // Keep only an empty revision of a known PR source so its old queued
      // request cannot execute after the links have been removed.
      const previous = await c.query("SELECT 1 FROM source_messages WHERE chat_id=$1 AND message_id=$2 LIMIT 1",
        [event.chatId,event.messageId]);
      if (!previous.rowCount) { await c.query("COMMIT"); return false; }
    }
    const saved = await c.query(`INSERT INTO source_messages
      (id,chat_id,message_id,sender_id,content,created_at,revision_at,metadata_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT DO NOTHING RETURNING id`,
      [event.id,event.chatId,event.messageId,event.senderId,content,event.createdAt,event.updatedAt??event.createdAt,event.metadataVersion??0]);
    if (saved.rowCount) {
      for (const job of ["pr.process"]) {
        await c.query("INSERT INTO outbox(job_name,payload) VALUES($1,$2)",
          [job, JSON.stringify({ eventId: event.id })]);
      }
    }
    await c.query("COMMIT");
    return Boolean(saved.rowCount);
  } catch (error) { await c.query("ROLLBACK"); throw error; }
  finally { c.release(); }
}
export async function isCurrentMessage(client: Pick<Pool,"query">, eventId: string) {
  const {rows}=await client.query(`SELECT m.id=(SELECT newer.id FROM source_messages newer
    WHERE newer.chat_id=m.chat_id AND newer.message_id=m.message_id
    ORDER BY revision_at DESC,received_at DESC,id DESC LIMIT 1) AS current
    FROM source_messages m WHERE m.id=$1`,[eventId]);
  return rows[0]?.current === true;
}
export async function getMessage(pool: Pool, eventId: string): Promise<MessageEvent | undefined> {
  const { rows } = await pool.query(`SELECT id,chat_id AS "chatId",message_id AS "messageId",
    sender_id AS "senderId",content,created_at AS "createdAt" FROM source_messages WHERE id=$1`, [eventId]);
  if (!rows[0]) return undefined;
  return { ...rows[0], createdAt: rows[0].createdAt.toISOString() };
}
