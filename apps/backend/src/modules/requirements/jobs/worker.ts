import {PgBoss} from "pg-boss";
import type {Pool,PoolClient} from "pg";
import type {AppConfig} from "../../../config/load.js";
import {featuresFor,redact} from "../../../config/load.js";
import {processRequirementRun} from "./process.js";
import {OWNER} from "../repositories/transaction.js";

const LEASE=410163;
export const REQUIREMENT_JOBS=["requirement.organize","requirement.analyze"] as const;
/** Recover only old queued runs for which neither the outbox nor pg-boss has
 * a live delivery. A locked business row serializes concurrent reconcilers. */
export async function reconcileQueuedRuns(pool:Pool) {
  const c=await pool.connect();
  try {
    await c.query("BEGIN");
    const rows=(await c.query(`SELECT r.id,r.kind,r.queue_recovery_count FROM requirement_ai_runs r
      WHERE r.owner_id=$1 AND r.status='queued' AND r.updated_at<now()-interval '2 minutes'
      AND NOT EXISTS(SELECT 1 FROM outbox o WHERE o.job_name=ANY($2::text[])
        AND o.payload->>'runId'=r.id::text AND o.sent_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM pgboss.job j WHERE j.name=ANY($2::text[])
        AND j.data->>'runId'=r.id::text AND j.state IN ('created','retry','active'))
      ORDER BY r.updated_at,r.sequence FOR UPDATE OF r SKIP LOCKED LIMIT 100`,[OWNER,REQUIREMENT_JOBS])).rows;
    for(const row of rows) {
      if(row.queue_recovery_count>=3) {
        await c.query(`UPDATE requirement_ai_runs SET status='failed',error='任务投递多次失败，请手动重试',updated_at=now()
          WHERE owner_id=$1 AND id=$2 AND status='queued'`,[OWNER,row.id]);
      } else {
        await c.query("INSERT INTO outbox(job_name,payload) VALUES($1,$2)",
          [row.kind==="organize"?"requirement.organize":"requirement.analyze",JSON.stringify({runId:row.id})]);
        await c.query(`UPDATE requirement_ai_runs SET queue_recovery_count=queue_recovery_count+1,updated_at=now()
          WHERE owner_id=$1 AND id=$2 AND status='queued'`,[OWNER,row.id]);
      }
    }
    await c.query("COMMIT");
    return rows.length;
  } catch(error){await c.query("ROLLBACK");throw error;}finally{c.release();}
}
export async function startRequirementsWorker(initial:AppConfig,pool:Pool,latest:()=>AppConfig=()=>initial) {
  if(!featuresFor(initial).requirements)throw new Error("Requirements feature is not enabled");
  let lease:PoolClient|undefined;const boss=new PgBoss(initial.runtime.databaseUrl),controller=new AbortController();
  const tasks:Promise<unknown>[]=[];
  const state:{pid:number;startedAt:string;ready:boolean;heartbeat?:string;lastError?:string;lastErrorAt?:string;
    lastErrorResolvedAt?:string;activeErrors:Record<string,string>}={pid:process.pid,startedAt:new Date().toISOString(),ready:false,activeErrors:{}};
  async function status(error?:unknown,scope="runtime") {
    state.heartbeat=new Date().toISOString();
    if(error){state.lastError=redact(initial,error).slice(0,400);state.lastErrorAt=state.heartbeat;state.activeErrors[scope]=state.lastError;}
    await pool.query(`INSERT INTO requirement_worker_status(id,data) VALUES(true,$1)
      ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=now()`,[JSON.stringify(state)]);
  }
  function loop(ms:number,scope:string,fn:()=>Promise<void>) {
    tasks.push((async()=>{while(!controller.signal.aborted) {
      try {await fn();if(state.activeErrors[scope]){delete state.activeErrors[scope];state.lastErrorResolvedAt=new Date().toISOString();await status();}}
      catch(error){await status(error,scope).catch(()=>{});console.error(redact(initial,error));}
      if(controller.signal.aborted)break;
      await new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);controller.signal.removeEventListener("abort",done);resolve();};
        const timer=setTimeout(done,ms);controller.signal.addEventListener("abort",done,{once:true});});
    }})());
  }
  try {
    lease=await pool.connect();
    if(!(await lease.query(`SELECT pg_try_advisory_lock(${LEASE}) AS acquired`)).rows[0].acquired)throw new Error("Another requirements worker is already running");
    await lease.query("SELECT set_config('application_name',$1,false)",[`hou-ge-requirements-worker:${process.pid}`]);
    boss.on("error",error=>{console.error(redact(initial,error));void status(error,"queue").catch(()=>{});});
    await boss.start();
    for(const name of REQUIREMENT_JOBS) {
      await boss.createQueue(name,{retryLimit:3,retryDelay:15,expireInSeconds:Math.max(300,Math.min(initial.model?.timeoutSeconds??90,180)*2+90)});
      await boss.work<{runId:string}>(name,{batchSize:1},async jobs=>{
        for(const job of jobs) {
          let config:AppConfig;
          try {config=latest();}
          catch(error) {
            await pool.query(`UPDATE requirement_ai_runs SET status='waiting_configuration',
              error='配置不可用，修复后请手动重试',updated_at=now()
              WHERE owner_id=$1 AND id=$2 AND status='queued'`,[OWNER,job.data.runId]);
            await status(error,"configuration").catch(()=>{});
            continue;
          }
          if(state.activeErrors.configuration){delete state.activeErrors.configuration;state.lastErrorResolvedAt=new Date().toISOString();await status();}
          await processRequirementRun(pool,config,job.data.runId);
        }
        if(state.activeErrors.queue){delete state.activeErrors.queue;state.lastErrorResolvedAt=new Date().toISOString();await status();}
      });
    }
    state.ready=true;await status();
    loop(2000,"outbox",async()=>{
      const c=await pool.connect();
      try {
        await c.query("BEGIN");
        const rows=(await c.query(`SELECT * FROM outbox WHERE sent_at IS NULL AND job_name=ANY($1::text[])
          ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 20`,[REQUIREMENT_JOBS])).rows;
        for(const row of rows){await boss.send(row.job_name,row.payload);await c.query("UPDATE outbox SET sent_at=now() WHERE id=$1",[row.id]);}
        await c.query("COMMIT");
      } catch(error){await c.query("ROLLBACK");throw error;}finally{c.release();}
    });
    loop(30_000,"recovery",async()=>{
      const c=await pool.connect();
      try {
        await c.query("BEGIN");
        // Invalidate expired attempts before redispatch; even a late response cannot commit.
        const rows=(await c.query(`UPDATE requirement_ai_runs SET status=CASE WHEN attempt<3 THEN 'queued' ELSE 'failed' END,
          error=CASE WHEN attempt<3 THEN '' ELSE '任务超时，请手动重试' END,attempt_token=NULL,lease_until=NULL,updated_at=now()
          WHERE status='running' AND lease_until<now() RETURNING id,kind,status`)).rows;
        for(const row of rows)if(row.status==="queued")await c.query("INSERT INTO outbox(job_name,payload) VALUES($1,$2)",
          [row.kind==="organize"?"requirement.organize":"requirement.analyze",JSON.stringify({runId:row.id})]);
        await c.query("COMMIT");
      } catch(error){await c.query("ROLLBACK");throw error;}finally{c.release();}
      await reconcileQueuedRuns(pool);
      await status();
    });
    return async()=>{
      controller.abort();await Promise.allSettled(tasks);await boss.stop({graceful:true,timeout:60_000});
      state.ready=false;await status().catch(()=>{});
      await lease!.query(`SELECT pg_advisory_unlock(${LEASE})`);lease!.release();await pool.end();
    };
  }catch(error) {
    controller.abort();await Promise.allSettled(tasks);await boss.stop().catch(()=>{});
    if(lease)lease.release(true);await pool.end();throw error;
  }
}
