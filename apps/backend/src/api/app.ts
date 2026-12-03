import Fastify from "fastify";
import {registerRequirementRoutes} from "../modules/requirements/index.js";
import fastifyStatic from "@fastify/static";
import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import type { Pool } from "pg";
import { root, redact, featuresFor, requirePrConfig, type AppConfig } from "../config/load.js";
import { GitHub } from "../integrations/github/client.js";
import { changeControl } from "../services/actions/controls.js";
import { resolveAction } from "../services/actions/resolve.js";
import { previewDeletion,deleteData } from "../services/data/manage.js";
import {authorStatistics,backfillAuthors} from "../services/reports/author-statistics.js";
export function buildApp(pool: Pool, current: () => AppConfig) {
  const app = Fastify({logger:false,bodyLimit:32_768});
  const prCurrent = () => requirePrConfig(current());
  app.addHook("onRequest",async (request,reply) => {
    const path = request.url.split("?")[0];
    if (!path.startsWith("/api/") || path === "/api/health") return;
    const given = Buffer.from(String(request.headers.authorization ?? ""));
    const expected = Buffer.from(`Bearer ${current().runtime.webToken}`);
    if (given.length !== expected.length || !timingSafeEqual(given,expected)) return reply.code(401).send({error:"unauthorized"});
    const features=featuresFor(current());
    if (path.startsWith("/api/requirement") && !features.requirements) return reply.code(404).send({error:"Requirements feature disabled"});
    if (!features.prApproval && path !== "/api/settings" && path !== "/api/settings/reload" && !path.startsWith("/api/requirement")) return reply.code(404).send({error:"PR approval disabled"});
  });
  app.setErrorHandler((error,request,reply) => {
    const validation = error instanceof z.ZodError;
    const status = validation ? 400 : (error as {statusCode?:number}).statusCode ?? 500;
    let message = "Configuration invalid or request failed; inspect server logs";
    try { message = validation ? "Invalid request fields" : redact(current(),error); } catch {}
    reply.code(status).send({error:message});
  });
  app.get("/api/health",async () => {await pool.query("SELECT 1");return {ok:true};});
  app.get("/api/settings",async () => {
    const base = current();
    const features = featuresFor(base);
    const requirementsRuntime=(await pool.query("SELECT data,updated_at FROM requirement_worker_status WHERE id=true")).rows[0];
    const requirementsWorker=(await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_locks
      WHERE locktype='advisory' AND classid=0 AND objid=410163 AND objsubid=1 AND granted
      AND database=(SELECT oid FROM pg_database WHERE datname=current_database())) AS running`)).rows[0].running;
    if (!features.prApproval) return {features,modelEnabled:base.model?.enabled??false,requirementsWorker,requirementsRuntime:requirementsRuntime?.data,
      paused:false,worker:false,chatIds:[],repositories:[],repositoryMode:"disabled",messageMode:"disabled",notificationChatId:"",exclusions:[]};
    const config = prCurrent();
    const paused = (await pool.query("SELECT paused FROM assistant_controls WHERE id=true")).rows[0]?.paused ?? false;
    const exclusions = (await pool.query("SELECT * FROM excluded_prs ORDER BY created_at DESC")).rows;
    const worker = (await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_locks
      WHERE locktype='advisory' AND classid=0 AND objid=410162 AND objsubid=1 AND granted
      AND database=(SELECT oid FROM pg_database WHERE datname=current_database())) AS running`)).rows[0].running;
    const runtime = (await pool.query("SELECT data FROM runtime_status WHERE id=true")).rows[0]?.data;
    return {features,requirementsWorker,requirementsRuntime:requirementsRuntime?.data,paused,exclusions,worker,chatIds:config.feishu.chatIds,repositories:config.github.repositories,
      repositoryMode:config.github.repositories.length ? "configured" : "any",messageMode:config.feishu.messageSource.mode,
      modelEnabled:config.model?.enabled ?? false,notificationChatId:config.feishu.notifications.chatId,runtime,
      defaults:{draft:"skip",history:"since-first-start",reapprove:"new-request-only"}};
  });
  app.post("/api/settings/reload",async () => {current();return {ok:true};});
  app.post("/api/controls",async request => {
    const {paused}=z.object({paused:z.boolean()}).parse(request.body);
    await changeControl(pool,async c => {await c.query("UPDATE assistant_controls SET paused=$1,updated_at=now() WHERE id=true",[paused]);});
    return {paused};
  });
  const target = z.object({owner:z.string().regex(/^[A-Za-z0-9_.-]+$/).transform(v=>v.toLowerCase()),
    repo:z.string().regex(/^[A-Za-z0-9_.-]+$/).transform(v=>v.toLowerCase()),number:z.number().int().positive(),excluded:z.boolean()});
  app.post("/api/exclusions",async request => {
    const ref=target.parse(request.body);
    await changeControl(pool,async c => {
      if (ref.excluded) await c.query("INSERT INTO excluded_prs(owner,repo,pr_number) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[ref.owner,ref.repo,ref.number]);
      else await c.query("DELETE FROM excluded_prs WHERE owner=$1 AND repo=$2 AND pr_number=$3",[ref.owner,ref.repo,ref.number]);
    });
    return {ok:true};
  });
  app.get("/api/actions",async () => (await pool.query(`SELECT a.*,m.chat_id,m.message_id,m.sender_id,m.content AS source_content,
    m.created_at AS source_time FROM pr_actions a JOIN source_messages m ON m.id=a.event_id ORDER BY a.created_at DESC,a.id DESC LIMIT 200`)).rows);
  app.get("/api/records",async request => {
    const query=z.object({
      q:z.string().trim().max(200).default(""),
      status:z.enum(["","approved","already-approved","dry-run","skipped","failed","uncertain","executing"]).default(""),
      from:z.iso.date().optional(),to:z.iso.date().optional(),
      page:z.coerce.number().int().min(1).max(100000).default(1),
      limit:z.coerce.number().int().min(1).max(100).default(25)
    }).parse(request.query);
    if (query.from && query.to && query.from>query.to) throw new z.ZodError([]);
    const values:unknown[]=[];
    const conditions:string[]=[];
    const add=(value:unknown)=>{values.push(value);return `$${values.length}`;};
    if(query.status) conditions.push(`a.status=${add(query.status)}`);
    if(query.q) {
      const term=add(`%${query.q.replace(/[\\%_]/g,"\\$&")}%`);
      conditions.push(`(a.owner || '/' || a.repo || ' #' || a.pr_number::text ILIKE ${term} OR a.title ILIKE ${term} OR a.reason ILIKE ${term})`);
    }
    if(query.from) conditions.push(`a.created_at >= (${add(query.from)}::date::timestamp AT TIME ZONE 'Asia/Shanghai')`);
    if(query.to) conditions.push(`a.created_at < ((${add(query.to)}::date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')`);
    const where=conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
    const from=` FROM pr_actions a JOIN source_messages m ON m.id=a.event_id${where}`;
    const total=Number((await pool.query(`SELECT count(*)::int AS total${from}`,values)).rows[0].total);
    const rows=(await pool.query(`SELECT a.*,m.chat_id,m.message_id,m.sender_id,m.content AS source_content,
      m.created_at AS source_time${from} ORDER BY a.created_at DESC,a.id DESC LIMIT $${values.length+1} OFFSET $${values.length+2}`,
      [...values,query.limit,(query.page-1)*query.limit])).rows;
    return {items:rows,total,page:query.page,limit:query.limit,agentId:"pr-approval"};
  });
  app.get("/api/messages",async () => (await pool.query(`SELECT m.*,r.status AS request_status,r.refs FROM source_messages m
    LEFT JOIN pr_requests r ON r.event_id=m.id ORDER BY received_at DESC LIMIT 200`)).rows);
  app.get("/api/source-records",async request => {
    const {page,limit}=z.object({
      page:z.coerce.number().int().min(1).max(100000).default(1),
      limit:z.coerce.number().int().min(1).max(100).default(25)
    }).parse(request.query);
    const total=Number((await pool.query("SELECT count(*)::int AS total FROM source_messages")).rows[0].total);
    const items=(await pool.query(`SELECT m.id,m.chat_id,m.message_id,m.sender_id,m.content,m.received_at,
      r.status AS request_status FROM source_messages m LEFT JOIN pr_requests r ON r.event_id=m.id
      ORDER BY m.received_at DESC,m.id DESC LIMIT $1 OFFSET $2`,[limit,(page-1)*limit])).rows;
    return {items,total,page,limit};
  });
  app.get("/api/pr-activity",async request => {
    const query=z.object({
      q:z.string().trim().max(200).default(""),
      author:z.string().regex(/^(unknown|[1-9][0-9]{0,19})$/).optional(),
      status:z.enum(["","no-action","approved","already-approved","dry-run","skipped","failed","uncertain","executing"]).default(""),
      from:z.iso.date().optional(),to:z.iso.date().optional(),
      page:z.coerce.number().int().min(1).max(100000).default(1),
      limit:z.coerce.number().int().min(1).max(100).default(25)
    }).parse(request.query);
    if(query.from && query.to && query.from>query.to) throw new z.ZodError([]);
    const values:unknown[]=[];
    const conditions:string[]=[];
    const add=(value:unknown)=>{values.push(value);return `$${values.length}`;};
    if(query.status==="no-action") conditions.push("NOT EXISTS(SELECT 1 FROM pr_actions a WHERE a.event_id=m.id)");
    else if(query.status) conditions.push(`EXISTS(SELECT 1 FROM pr_actions a WHERE a.event_id=m.id AND a.status=${add(query.status)})`);
    if(query.author) {
      const match=query.author==="unknown"?"author.author_id IS NULL":`author.author_id=${add(query.author)}`;
      conditions.push(`EXISTS(SELECT 1 FROM pr_requests req
        CROSS JOIN LATERAL jsonb_to_recordset(req.refs) AS ref(owner text,repo text,number bigint)
        LEFT JOIN LATERAL (SELECT a.author_id FROM pr_actions a
          WHERE lower(a.owner)=lower(ref.owner) AND lower(a.repo)=lower(ref.repo)
            AND a.pr_number=ref.number AND a.author_id IS NOT NULL
          ORDER BY a.updated_at DESC,a.id DESC LIMIT 1) author ON true
        WHERE req.event_id=m.id AND req.status='identified' AND ${match})`);
    }
    if(query.q) {
      const term=add(`%${query.q.replace(/[\\%_]/g,"\\$&")}%`);
      conditions.push(`(m.content ILIKE ${term} OR EXISTS(SELECT 1 FROM pr_actions a WHERE a.event_id=m.id
        AND (a.owner || '/' || a.repo || ' #' || a.pr_number::text ILIKE ${term} OR a.title ILIKE ${term} OR a.reason ILIKE ${term})))`);
    }
    if(query.from) conditions.push(`m.received_at >= (${add(query.from)}::date::timestamp AT TIME ZONE 'Asia/Shanghai')`);
    if(query.to) conditions.push(`m.received_at < ((${add(query.to)}::date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')`);
    const where=conditions.length?` WHERE ${conditions.join(" AND ")}`:"";
    const total=Number((await pool.query(`SELECT count(*)::int AS total FROM source_messages m${where}`,values)).rows[0].total);
    const items=(await pool.query(`SELECT m.id,m.chat_id,m.message_id,m.sender_id,m.content,m.received_at,
      r.status AS request_status,COALESCE((SELECT json_agg(json_build_object(
        'id',a.id::text,'owner',a.owner,'repo',a.repo,'pr_number',a.pr_number,
        'title',a.title,'status',a.status,'reason',a.reason,'mode',a.mode,'login',a.login,'author_login',latest_author.author_login,
        'head_sha',a.head_sha,'pr_state',a.pr_state,'processed_at',a.processed_at,'review_id',a.review_id::text
      ) ORDER BY a.created_at DESC,a.id DESC) FROM pr_actions a
      LEFT JOIN LATERAL (SELECT known.author_login FROM pr_actions known
        WHERE lower(known.owner)=lower(a.owner) AND lower(known.repo)=lower(a.repo)
          AND known.pr_number=a.pr_number AND known.author_id IS NOT NULL
        ORDER BY known.updated_at DESC,known.id DESC LIMIT 1) latest_author ON true
      WHERE a.event_id=m.id),'[]'::json) AS actions
      FROM source_messages m LEFT JOIN pr_requests r ON r.event_id=m.id${where}
      ORDER BY m.received_at DESC,m.id DESC LIMIT $${values.length+1} OFFSET $${values.length+2}`,
      [...values,query.limit,(query.page-1)*query.limit])).rows;
    return {items,total,page:query.page,limit:query.limit};
  });
  app.get("/api/pr-author-statistics",async request => {
    const {kind,date}=z.object({kind:z.enum(["daily","weekly"]),date:z.iso.date()}).parse(request.query);
    return authorStatistics(pool,kind,date);
  });
  app.post("/api/pr-authors/backfill",async request => {
    const {cursor}=z.object({cursor:z.object({
      owner:z.string().regex(/^[a-z0-9_.-]+$/).max(100),
      repo:z.string().regex(/^[a-z0-9_.-]+$/).max(100),
      number:z.number().int().positive().safe()
    }).nullable().optional()}).parse(request.body);
    const config=prCurrent();
    return backfillAuthors(pool,config,new GitHub(config),cursor??undefined);
  });
  app.get("/api/notifications",async () => (await pool.query("SELECT * FROM notifications ORDER BY id DESC LIMIT 100")).rows);
  app.get("/api/notification-review",async request=>{
    const query=z.object({before:z.string().refine(v=>/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n)
      .optional(),limit:z.coerce.number().int().min(1).max(100).default(25)}).strict().parse(request.query);
    const rows=(await pool.query(`SELECT id::text,key,status,target_chat_id,error,check_attempts,next_check_at,created_at
      FROM notifications WHERE status IN ('sending','uncertain','manual_review')
        AND ($1::bigint IS NULL OR id<$1) ORDER BY id DESC LIMIT $2`,[query.before??null,query.limit+1])).rows;
    const items=rows.slice(0,query.limit);
    return {items,nextBefore:rows.length>query.limit?items.at(-1).id:null};
  });
  app.get("/api/reports",async () => (await pool.query("SELECT * FROM reports ORDER BY created_at DESC LIMIT 50")).rows);
  app.post("/api/data/preview",async request => previewDeletion(pool,request.body,current().runtime.webToken));
  app.post("/api/data/delete",async request => deleteData(pool,request.body,current().runtime.webToken));
  app.post("/api/reports",async request => {
    const data=z.object({kind:z.enum(["daily","weekly","monthly"]),previous:z.boolean().default(false)}).parse(request.body);
    await pool.query("INSERT INTO outbox(job_name,payload) VALUES('report.generate',$1)",[JSON.stringify(data)]);
    return {queued:true};
  });
  app.post<{Params:{id:string}}>("/api/actions/:id/retry",async (request,reply) => {
    const id=z.coerce.number().int().positive().parse(request.params.id);
    const action=(await pool.query("SELECT * FROM pr_actions WHERE id=$1",[id])).rows[0];
    if (!action) return reply.code(404).send({error:"Action not found"});
    if (["executing","uncertain","approved","already-approved"].includes(action.status)) return reply.code(409).send({error:"Reconcile unresolved actions before retry; completed actions need a new source request"});
    // Only this source is replayed; runtime mode and all current controls apply.
    await pool.query("INSERT INTO outbox(job_name,payload) VALUES('pr.process',$1)",[JSON.stringify({eventId:action.event_id})]);
    return {queued:true};
  });
  app.post<{Params:{id:string}}>("/api/actions/:id/reconcile",async request => {
    const id=z.coerce.number().int().positive().parse(request.params.id);
    const github=new GitHub(prCurrent());await github.initialize();
    return {status:await resolveAction(pool,github,id)};
  });
  registerRequirementRoutes(app,pool,current);
  const webRoot=resolve(root,"apps/web/dist");
  if (existsSync(webRoot)) {
    app.register(fastifyStatic,{root:webRoot,prefix:"/"});
  }
  return app;
}
