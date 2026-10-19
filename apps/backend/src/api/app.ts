import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import type { Pool } from "pg";
import { root, redact, type Config } from "../config/load.js";
import { GitHub } from "../integrations/github/client.js";
import { changeControl } from "../services/actions/controls.js";
import { resolveAction } from "../services/actions/resolve.js";
import { previewDeletion,deleteData } from "../services/data/manage.js";
export function buildApp(pool: Pool, current: () => Config) {
  const app = Fastify({logger:false,bodyLimit:32_768});
  app.addHook("onRequest",async (request,reply) => {
    const path = request.url.split("?")[0];
    if (!path.startsWith("/api/") || path === "/api/health") return;
    const given = Buffer.from(String(request.headers.authorization ?? ""));
    const expected = Buffer.from(`Bearer ${current().runtime.webToken}`);
    if (given.length !== expected.length || !timingSafeEqual(given,expected)) return reply.code(401).send({error:"unauthorized"});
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
    const config = current();
    const paused = (await pool.query("SELECT paused FROM assistant_controls WHERE id=true")).rows[0]?.paused ?? false;
    const exclusions = (await pool.query("SELECT * FROM excluded_prs ORDER BY created_at DESC")).rows;
    const worker = (await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_locks
      WHERE locktype='advisory' AND classid=0 AND objid=410162 AND objsubid=1 AND granted
      AND database=(SELECT oid FROM pg_database WHERE datname=current_database())) AS running`)).rows[0].running;
    const runtime = (await pool.query("SELECT data FROM runtime_status WHERE id=true")).rows[0]?.data;
    return {paused,exclusions,worker,chatIds:config.feishu.chatIds,repositories:config.github.repositories,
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
  app.get("/api/messages",async () => (await pool.query(`SELECT m.*,r.status AS request_status,r.refs FROM source_messages m
    LEFT JOIN pr_requests r ON r.event_id=m.id ORDER BY received_at DESC LIMIT 200`)).rows);
  app.get("/api/notifications",async () => (await pool.query("SELECT * FROM notifications ORDER BY id DESC LIMIT 100")).rows);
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
    const github=new GitHub(current());await github.initialize();
    return {status:await resolveAction(pool,github,id)};
  });
  const webRoot=resolve(root,"apps/web/dist");
  if (existsSync(webRoot)) {
    app.register(fastifyStatic,{root:webRoot,prefix:"/"});
  }
  return app;
}
