import { PgBoss } from "pg-boss";
import type { Pool } from "pg";
import type { Config } from "../../config/load.js";
import { redact } from "../../config/load.js";
import { listen, pullChat, verifyUser } from "../../integrations/feishu/cli.js";
import { normalizeMessage } from "../../integrations/feishu/normalize.js";
import { storeMessage } from "../../db/messages.js";
import { GitHub,pullAuthor } from "../../integrations/github/client.js";
import { processPr } from "../../agents/pr-approval/process.js";
import { extractRefs } from "../../agents/pr-approval/rules.js";
import { generateReport } from "../../services/reports/generate.js";
import { deliverNotifications } from "../../services/reminders/notify.js";
import type { Period } from "@hou-ge/contracts";
import { resolveAction } from "../../services/actions/resolve.js";
import { pollFailed,pollSucceeded,restorePollState,type PollHealth } from "./poll-health.js";
import { acquireWorkerLease, WORKER_LEASE } from "./worker-lease.js";

export async function startWorker(initial: Config, pool: Pool,
  latestConfig: () => Config = () => initial) {
  const lease = await acquireWorkerLease(pool);
  const boss = new PgBoss(initial.runtime.databaseUrl);
  const controller = new AbortController();
  const tasks: Promise<unknown>[] = [];
  const runtime: {pid:number;startedAt:string;ready:boolean;sendFeishu:boolean;login:string;mode:string;
    heartbeat?:string;lastError?:string;lastErrorAt?:string;lastErrorResolvedAt?:string;
    activeErrors:Record<string,{message:string;at:string}>;feishu:PollHealth} = {
    pid:process.pid,startedAt:new Date().toISOString(),ready:false,sendFeishu:process.env.SEND_FEISHU === "1",
    login:"",mode:"dry-run",activeErrors:{},feishu:{status:"starting",consecutiveFailures:0}
  };
  async function saveRuntime(error?: unknown, scope = "runtime") {
    const now = new Date().toISOString();
    runtime.heartbeat = now;
    if (error) {
      const message = redact(initial,error);
      runtime.lastError = message;
      runtime.lastErrorAt = now;
      runtime.activeErrors = {...runtime.activeErrors,[scope]:{message,at:now}};
      delete runtime.lastErrorResolvedAt;
    }
    await pool.query(`INSERT INTO runtime_status(id,data) VALUES(true,$1)
      ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=now()`,[JSON.stringify(runtime)]);
  }
  async function clearRuntimeError(scope: string) {
    if (!runtime.activeErrors[scope]) return;
    const activeErrors = {...runtime.activeErrors};
    delete activeErrors[scope];
    runtime.activeErrors = activeErrors;
    runtime.lastErrorResolvedAt = new Date().toISOString();
    await saveRuntime();
  }
  try {
    const previous=(await pool.query("SELECT data FROM runtime_status WHERE id=true")).rows[0]?.data;
    Object.assign(runtime,restorePollState(previous));
    if (initial.feishu.identity === "user") await verifyUser(initial);
    const github = new GitHub(initial);
    await github.initialize();
    const live = process.env.APPROVE_ENABLED === "1";
    runtime.login = github.login;
    runtime.mode = live ? "live" : "dry-run";
    await saveRuntime();
    console.log(`GitHub=${github.login}, approval=${live ? "LIVE" : "DRY-RUN"}`);
    const monitor = (message: string) => console.log(`[Feishu] ${new Date().toISOString()} ${message}`);
    monitor(`监测启动 identity=${initial.feishu.identity} source=${initial.feishu.messageSource.mode} groups=${initial.feishu.chatIds.length} interval=${initial.feishu.messageSource.pollIntervalSeconds}s overlap=${initial.feishu.messageSource.overlapSeconds}s approval=${runtime.mode}`);
    boss.on("error", error => console.error(redact(initial,error)));
    await boss.start();
    for (const name of ["pr.process","report.generate","notify.deliver"]) {
      await boss.createQueue(name, { retryLimit: 3, retryDelay: 10, expireInSeconds: 300 });
    }
    await boss.work<{ eventId: string }>("pr.process", { batchSize: 1 }, async jobs => {
      for (const job of jobs) {
        try {
          monitor(`PR任务开始 event=${job.data.eventId}`);
          const config = latestConfig();
          const currentGitHub = new GitHub(config);
          await currentGitHub.initialize();
          runtime.login = currentGitHub.login;
          await saveRuntime();
          await processPr(pool,config,currentGitHub,job.data.eventId,live,latestConfig);
          await clearRuntimeError("pr");
        } catch (error) {
          console.error(`[PR] ${new Date().toISOString()} 任务失败 event=${job.data.eventId} error=${redact(initial,error)}`);
          await saveRuntime(error,"pr").catch(() => {});
          throw error;
        }
      }
    });
    await boss.work<{kind:Period;previous:boolean}>("report.generate",async jobs => {
      try {
        for (const job of jobs) await generateReport(pool,latestConfig(),job.data.kind,job.data.previous);
        await clearRuntimeError("report");
      } catch (error) {
        await saveRuntime(error,"report").catch(() => {});
        throw error;
      }
    });
    for (const [kind,cron] of [["daily","0 8 * * *"],["weekly","0 8 * * 1"],["monthly","0 8 1 * *"]]) {
      await boss.schedule("report.generate",cron,{kind,previous:true},{tz:"Asia/Shanghai",key:kind});
    }
    await boss.work("notify.deliver",async () => {
      try {
        await deliverNotifications(pool,latestConfig());
        await clearRuntimeError("notification");
      } catch (error) {
        await saveRuntime(error,"notification").catch(() => {});
        throw error;
      }
    });
    await boss.schedule("notify.deliver","*/1 * * * *",{},{tz:"Asia/Shanghai"});
    // Establish the history boundary before accepting live events.
    for (const chatId of initial.feishu.chatIds) {
      await pool.query("INSERT INTO chat_cursors(chat_id,until_at) VALUES($1,now()) ON CONFLICT DO NOTHING",[chatId]);
    }
    const receive = async (raw: unknown, fallbackChat = "") => {
      let event;
      try { event = normalizeMessage(raw,fallbackChat); }
      catch (error) {
        if (error instanceof Error && error.message === "Ignored bot message") {
          monitor(`消息跳过 chat=${fallbackChat || "event"} reason=机器人消息`);
          return;
        }
        throw error;
      }
      const config = latestConfig();
      const source = `chat=${event.chatId} message=${event.messageId} createdAt=${event.createdAt}`;
      if (!config.feishu.chatIds.includes(event.chatId)) {
        monitor(`消息跳过 ${source} reason=不在关注群范围`);
        return;
      }
      const cursor = (await pool.query("SELECT started_at FROM chat_cursors WHERE chat_id=$1",[event.chatId])).rows[0];
      if (!cursor) {
        await pool.query("INSERT INTO chat_cursors(chat_id,until_at) VALUES($1,now()) ON CONFLICT DO NOTHING",[event.chatId]);
        monitor(`消息跳过 ${source} reason=新群建立时间边界`);
        return;
      }
      if (new Date(event.createdAt) < new Date(cursor.started_at)) {
        monitor(`消息跳过 ${source} reason=早于首次监测时间 startedAt=${new Date(cursor.started_at).toISOString()}`);
        return;
      }
      const inserted = await storeMessage(pool,config,event);
      const hasPrLinks = extractRefs(event.content).length > 0;
      const reason = inserted ? (hasPrLinks ? "PR链接已保存，等待状态检查" : "链接已移除，仅记录失效修订") :
        (hasPrLinks ? "重复消息，无需重复处理" : "无有效PR链接或重复失效修订，不保存聊天正文");
      monitor(`${inserted ? "消息已入库并排队" : "消息跳过"} ${source} event=${event.id} reason=${reason}`);
    };
    function loop(seconds: number, task: () => Promise<void>, polling=false, scope?: string) {
      tasks.push((async () => {
        while (!controller.signal.aborted) {
          try {
            await task();
            if (scope) await clearRuntimeError(scope);
          } catch (error) {
            console.error(redact(initial,error));
            if(polling) runtime.feishu=pollFailed(runtime.feishu,redact(initial,error));
            await saveRuntime(polling ? undefined : error,polling ? undefined : scope).catch(() => {});
          }
          if (controller.signal.aborted) break;
          await new Promise<void>(resolve => {
            const finish = () => { clearTimeout(timer); controller.signal.removeEventListener("abort",finish); resolve(); };
            const timer = setTimeout(finish,seconds*1000);
            controller.signal.addEventListener("abort",finish,{once:true});
          });
        }
      })());
    }
    loop(30,async () => {await saveRuntime();});
    loop(2, async () => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const { rows } = await c.query(`SELECT * FROM outbox WHERE sent_at IS NULL
          AND job_name = ANY(ARRAY['pr.process','report.generate','notify.deliver'])
          ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 20`);
        for (const row of rows) {
          await boss.send(row.job_name,row.payload);
          await c.query("UPDATE outbox SET sent_at=now() WHERE id=$1",[row.id]);
        }
        await c.query("COMMIT");
      } catch (error) { await c.query("ROLLBACK"); throw error; }
      finally { c.release(); }
    },false,"outbox");
    loop(initial.feishu.messageSource.pollIntervalSeconds,async () => {
      const config = latestConfig();
      const failures:string[]=[];
      for (const chatId of config.feishu.chatIds) {
        const row = (await pool.query("SELECT until_at FROM chat_cursors WHERE chat_id=$1",[chatId])).rows[0];
        if (!row) {
          await pool.query("INSERT INTO chat_cursors(chat_id,until_at) VALUES($1,now()) ON CONFLICT DO NOTHING",[chatId]);
          monitor(`建立群监测游标 chat=${chatId}，下轮开始读取`);
          continue;
        }
        const end = new Date();
        const start = new Date(new Date(row.until_at).getTime() - config.feishu.messageSource.overlapSeconds*1000);
        const began = Date.now();
        monitor(`轮询开始 chat=${chatId} identity=${config.feishu.identity} source=${config.feishu.messageSource.mode} from=${start.toISOString()} to=${end.toISOString()}`);
        try {
          const messages = await pullChat(config,chatId,start,end);
          for (const raw of messages) await receive(raw,chatId);
          await pool.query("UPDATE chat_cursors SET until_at=$2 WHERE chat_id=$1",[chatId,end]);
          monitor(`轮询成功 chat=${chatId} fetched=${messages.length} durationMs=${Date.now()-began} cursor=${end.toISOString()} nextPollIn=${initial.feishu.messageSource.pollIntervalSeconds}s`);
        } catch (error) {
          console.error(`[Feishu] ${new Date().toISOString()} 轮询失败 chat=${chatId} durationMs=${Date.now()-began} 游标未推进，将在后续轮询重试 error=${redact(config,error)}`);
          failures.push(`chat=${chatId}: ${redact(config,error)}`);
        }
      }
      if(failures.length)throw new Error(`Feishu polling failed for ${failures.length} chat(s):\n${failures.join("\n")}`);
      runtime.feishu=pollSucceeded(runtime.feishu);
      await saveRuntime();
    },true);
    loop(initial.github.syncIntervalSeconds,async () => {
      const config = latestConfig();
      const currentGitHub = new GitHub(config);
      const unresolved = (await pool.query(`SELECT id FROM pr_actions
        WHERE mode='live' AND status IN ('executing','uncertain') ORDER BY updated_at LIMIT 100`)).rows;
      if (unresolved.length) {
        await currentGitHub.initialize();
        for (const action of unresolved) {
          try { await resolveAction(pool,currentGitHub,Number(action.id)); }
          catch (error) { await saveRuntime(error,"sync"); }
        }
      }
      const {rows} = await pool.query(`SELECT owner,repo,pr_number AS number FROM pr_actions
        WHERE pr_state NOT IN ('closed','merged') GROUP BY owner,repo,pr_number
        ORDER BY min(synced_at) NULLS FIRST LIMIT 100`);
      const failures:string[]=[];
      for (const ref of rows) {
        try {
          const pr = await currentGitHub.pull(ref);
          const author=pullAuthor(pr);
          await pool.query(`UPDATE pr_actions SET pr_state=$4,synced_at=now(),title=$5,
            author_id=COALESCE($6,author_id),author_login=COALESCE($7,author_login),
            author_avatar_url=COALESCE($8,author_avatar_url)
            WHERE owner=$1 AND repo=$2 AND pr_number=$3`,
            [ref.owner,ref.repo,ref.number,pr.merged ? "merged" : pr.state,pr.title,author?.id??null,author?.login??null,author?.avatar??null]);
        } catch (error) {
          console.error(redact(config,error));
          failures.push(`PR ${ref.owner}/${ref.repo}#${ref.number}: ${redact(config,error)}`);
        }
      }
      if (failures.length) throw new Error(`GitHub 状态同步失败 ${failures.length} 项：\n${failures.join("\n")}`);
      await clearRuntimeError("sync");
    },false,"sync");
    if (initial.feishu.messageSource.mode === "events") {
      tasks.push((async () => {
        while (!controller.signal.aborted) {
          try { await listen(latestConfig(),receive,controller.signal); }
          catch (error) {
            console.error(redact(initial,error));
            await saveRuntime(error,"events").catch(() => {});
            if (!controller.signal.aborted) await new Promise(r => setTimeout(r,3000));
          }
        }
      })());
    }
    runtime.ready = true;
    if (runtime.lastError) runtime.lastErrorResolvedAt = new Date().toISOString();
    await saveRuntime();
    return async () => {
      monitor("监测正在停止");
      controller.abort();
      await Promise.allSettled(tasks);
      monitor("消息监测已停止");
      await boss.stop({ graceful: true, timeout: 60_000 });
      await lease.query(`SELECT pg_advisory_unlock(${WORKER_LEASE})`);
      lease.release();
      await pool.end();
    };
  } catch (error) {
    controller.abort();
    await Promise.allSettled(tasks);
    await boss.stop().catch(() => {});
    await lease.query(`SELECT pg_advisory_unlock(${WORKER_LEASE})`);
    lease.release();
    await pool.end();
    throw error;
  }
}
