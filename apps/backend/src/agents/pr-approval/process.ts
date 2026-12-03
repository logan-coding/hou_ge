import type { Pool } from "pg";
import type { Config } from "../../config/load.js";
import { redact } from "../../config/load.js";
import { getMessage,isCurrentMessage,sourceLockKey } from "../../db/messages.js";
import {pullAuthor,type GitHubPort} from "../../integrations/github/client.js";
import { allowed, ineligible, currentApproval, extractRefs } from "./rules.js";
import { identifyRequest } from "./identify.js";
import { blocked, controlLock } from "../../services/actions/controls.js";

export async function processPr(pool: Pool, initial: Config, github: GitHubPort,
  eventId: string, live: boolean, latestConfig: () => Config = () => initial) {
  const event = await getMessage(pool,eventId);
  if (!event) {
    console.log(`[PR] ${new Date().toISOString()} event=${eventId} 请求跳过 reason=来源不存在或已手动删除`);
    return;
  }
  const log = (message: string) => console.log(`[PR] ${new Date().toISOString()} message=${event.messageId} event=${eventId} ${message}`);
  if (!latestConfig().feishu.chatIds.includes(event.chatId)) {
    // Historical replays still need a result; per-target checks below prevent
    // any GitHub access or approval while the source remains out of scope.
    log("来源群不在关注范围，将识别PR并记录跳过结果");
  }
  const links = extractRefs(event.content);
  log(`开始识别 prLinks=${links.length} targets=${JSON.stringify(links)} trigger=pr-link mode=${live ? "live" : "dry-run"}`);
  const refs = await identifyRequest(pool,initial,event);
  const requestStatus = refs.length ? "identified" : "ignored";
  await pool.query(`INSERT INTO pr_requests(event_id,status,refs) VALUES($1,$2,$3)
    ON CONFLICT(event_id) DO UPDATE SET status=excluded.status,refs=excluded.refs,updated_at=now()`,
    [eventId, requestStatus, JSON.stringify(refs)]);
  const classificationReason = refs.length ? "发现PR链接，检查状态并处理" : "当前消息无有效GitHub-PR链接";
  log(`识别结果 status=${requestStatus} targets=${JSON.stringify(refs)} reason=${classificationReason}`);
  const versionRetries = new Map<string,number>();
  for (const ref of refs) {
    const client = await pool.connect();
    const key = `${ref.owner}/${ref.repo}#${ref.number}:${github.login}`.toLowerCase();
    let sha = "", status = "failed", reason = "", prState = "", title = "";
    let author:ReturnType<typeof pullAuthor>=null;
    let reviewId: number | null = null;
    const mode = live ? "live" : "dry-run";
    let targetLocked = false, controlsLocked = false, sourceLocked = false;
    const sourceKey=sourceLockKey(event.chatId,event.messageId);
    log(`核对PR target=${ref.owner}/${ref.repo}#${ref.number} login=${github.login}`);
    try {
      await client.query("SELECT pg_advisory_lock(hashtextextended($1,0))", [key]);
      targetLocked = true;
      await client.query("SELECT pg_advisory_lock_shared($1)", [controlLock]);
      controlsLocked = true;
      const config = latestConfig();
      const stop = !(await isCurrentMessage(client,eventId)) ? "source-superseded" : await blocked(client,ref);
      if (stop || !config.feishu.chatIds.includes(event.chatId) || !allowed(ref,config.github.repositories)) {
        status = "skipped";
        reason = stop ?? (!config.feishu.chatIds.includes(event.chatId) ? "outside-groups" : "outside-repositories");
      } else {
        const first = await github.pull(ref);
        if (!first.user?.login) throw new Error("PR author unavailable; approval not attempted");
        author=pullAuthor(first);
        sha = first.head.sha; title = first.title;
        prState = first.merged ? "merged" : first.state;
        const excluded = ineligible(first,github.login);
        if (excluded) { status = "skipped"; reason = excluded; }
        else {
          const approved = currentApproval(await github.reviews(ref),github.login,sha);
          // Reconcile persisted intents even when the retry came from another message.
          if (approved) {
            await client.query(`UPDATE pr_actions SET status='approved',review_id=$6,
              reason='verified remotely',processed_at=now(),updated_at=now()
              WHERE owner=$1 AND repo=$2 AND pr_number=$3 AND head_sha=$4 AND lower(login)=lower($5)
              AND mode='live' AND status IN ('executing','uncertain')`,
              [ref.owner,ref.repo,ref.number,sha,github.login,approved.id]);
            status = "already-approved"; reviewId = approved.id;
          } else if (!live) { status = "dry-run"; reason = "eligible; no write performed"; }
          else {
            const unresolved = await client.query(`SELECT event_id,status FROM pr_actions
              WHERE owner=$1 AND repo=$2 AND pr_number=$3 AND lower(login)=lower($4)
              AND mode='live' AND status IN ('executing','uncertain') LIMIT 1`,
              [ref.owner,ref.repo,ref.number,github.login]);
            const previous = await client.query(`SELECT status FROM pr_actions
              WHERE event_id=$1 AND owner=$2 AND repo=$3 AND pr_number=$4
              AND lower(login)=lower($5) AND mode='live' AND status IN ('approved','already-approved') LIMIT 1`,
              [eventId,ref.owner,ref.repo,ref.number,github.login]);
            if (unresolved.rowCount) {
              status = unresolved.rows[0].event_id === eventId ? "uncertain" : "skipped";
              reason = "Previous attempt not confirmed; inspect before retry";
            } else if (previous.rowCount) {
              status = "skipped"; reason = "same request already executed; new request required";
            } else {
              const latest = await github.pull(ref);
              // Source revisions take the exclusive transaction lock on this same key.
              // Keep this lock through the persisted result so an accepted edit cannot
              // slip between the final version check and the remote approval.
              await client.query("SELECT pg_advisory_lock_shared(hashtextextended($1,0))",[sourceKey]);
              sourceLocked=true;
              const finalConfig = latestConfig();
              if (!(await isCurrentMessage(client,eventId))) {
                status = "skipped"; reason = "source-superseded";
              } else if (!finalConfig.feishu.chatIds.includes(event.chatId) || !allowed(ref,finalConfig.github.repositories)) {
                status = "skipped"; reason = "scope-changed";
              } else if (finalConfig.github.auth.token !== initial.github.auth.token) {
                status = "skipped"; reason = "identity-config-changed; new processing required";
              } else if (ineligible(latest,github.login)) {
                status = "skipped"; reason = ineligible(latest,github.login)!;
              } else if (latest.head.sha !== sha) {
                status = "skipped"; reason = "state-or-version-changed; rechecking current version";
              } else {
                await client.query(`INSERT INTO pr_actions
                  (event_id,owner,repo,pr_number,head_sha,login,mode,status,pr_state,title,author_id,author_login,author_avatar_url)
                  VALUES($1,$2,$3,$4,$5,$6,$7,'executing',$8,$9,$10,$11,$12)
                  ON CONFLICT(event_id,owner,repo,pr_number,head_sha,login,mode)
                  DO UPDATE SET status='executing',updated_at=now(),
                    author_id=COALESCE(excluded.author_id,pr_actions.author_id),
                    author_login=COALESCE(excluded.author_login,pr_actions.author_login),
                    author_avatar_url=COALESCE(excluded.author_avatar_url,pr_actions.author_avatar_url)`,
                  [eventId,ref.owner,ref.repo,ref.number,sha,github.login,mode,prState,title,author?.id??null,author?.login??null,author?.avatar??null]);
                try {
                  const result = await github.approve(ref,sha);
                  if (result.state !== "APPROVED" || result.commit_id !== sha ||
                      result.user.login.toLowerCase() !== github.login.toLowerCase()) {
                    throw new Error("Approval response did not match target identity/version");
                  }
                  status = "approved"; reviewId = result.id;
                } catch {
                  status = "uncertain"; reason = "Write result not confirmed";
                  const remote = currentApproval(await github.reviews(ref),github.login,sha);
                  if (remote) { status = "approved"; reviewId = remote.id; reason = "verified remotely"; }
                }
              }
            }
          }
        }
      }
    } catch (error) {
      const previous = await client.query(`SELECT 1 FROM pr_actions WHERE event_id=$1
        AND owner=$2 AND repo=$3 AND pr_number=$4 AND head_sha=$5 AND login=$6
        AND mode=$7 AND status IN ('executing','uncertain')`,
        [eventId,ref.owner,ref.repo,ref.number,sha,github.login,mode]);
      status = previous.rowCount ? "uncertain" : "failed";
      reason = redact(initial,error);
    } finally {
      try {
        if (sha) {
          // A transient read failure persists an unknown-head row. Reuse it on retry
          // instead of leaving a permanent failed row beside the successful result.
          const adopted = await client.query(`UPDATE pr_actions SET head_sha=$6,updated_at=now()
            WHERE event_id=$1 AND owner=$2 AND repo=$3 AND pr_number=$4
            AND lower(login)=lower($5) AND mode=$7 AND head_sha='' AND status='failed'
            AND NOT EXISTS(SELECT 1 FROM pr_actions existing
              WHERE existing.event_id=$1 AND existing.owner=$2 AND existing.repo=$3
              AND existing.pr_number=$4 AND existing.head_sha=$6
              AND lower(existing.login)=lower($5) AND existing.mode=$7)
            RETURNING id`,
            [eventId,ref.owner,ref.repo,ref.number,github.login,sha,mode]);
          if (!adopted.rowCount) {
            // A successful row for this version already exists. Remove only the
            // stale unknown-head failure artifact; the verified row remains intact.
            await client.query(`DELETE FROM pr_actions stale
              WHERE stale.event_id=$1 AND stale.owner=$2 AND stale.repo=$3
              AND stale.pr_number=$4 AND lower(stale.login)=lower($5)
              AND stale.mode=$7 AND stale.head_sha='' AND stale.status='failed'
              AND EXISTS(SELECT 1 FROM pr_actions existing
                WHERE existing.event_id=$1 AND existing.owner=$2 AND existing.repo=$3
                AND existing.pr_number=$4 AND existing.head_sha=$6
                AND lower(existing.login)=lower($5) AND existing.mode=$7)`,
              [eventId,ref.owner,ref.repo,ref.number,github.login,sha,mode]);
          }
        }
        const saved = await client.query(`INSERT INTO pr_actions
          (event_id,owner,repo,pr_number,head_sha,login,mode,status,review_id,reason,pr_state,title,author_id,author_login,author_avatar_url)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
          ON CONFLICT(event_id,owner,repo,pr_number,head_sha,login,mode)
          DO UPDATE SET
          status=CASE WHEN pr_actions.status IN ('approved','already-approved') THEN pr_actions.status ELSE excluded.status END,
          review_id=CASE WHEN pr_actions.status IN ('approved','already-approved') THEN pr_actions.review_id ELSE excluded.review_id END,
          reason=CASE WHEN pr_actions.status IN ('approved','already-approved') THEN pr_actions.reason ELSE excluded.reason END,
          pr_state=excluded.pr_state,title=excluded.title,updated_at=now(),
          author_id=COALESCE(excluded.author_id,pr_actions.author_id),
          author_login=COALESCE(excluded.author_login,pr_actions.author_login),
          author_avatar_url=COALESCE(excluded.author_avatar_url,pr_actions.author_avatar_url),
          processed_at=CASE WHEN pr_actions.status IN ('approved','already-approved') THEN pr_actions.processed_at ELSE now() END
          RETURNING status,reason`,
          [eventId,ref.owner,ref.repo,ref.number,sha,github.login,mode,status,reviewId,reason,prState,title,author?.id??null,author?.login??null,author?.avatar??null]);
        log(`处理结果 target=${ref.owner}/${ref.repo}#${ref.number} mode=${mode} status=${saved.rows[0].status} head=${sha || "unknown"} reason=${JSON.stringify(redact(initial,saved.rows[0].reason || saved.rows[0].status))}`);
        if (["failed","uncertain"].includes(status)) {
          const noticeKey = `pr:${eventId}:${key}:${sha}:${mode}`;
          await client.query(`INSERT INTO notifications(key,text) VALUES($1,$2) ON CONFLICT DO NOTHING`,
            [noticeKey,`[hou_ge:${noticeKey}]\nPR ${ref.owner}/${ref.repo}#${ref.number}：${status}\n${reason}\n请在 PR 助理中核对。`]);
        }
      } finally {
        try {
          if (sourceLocked) await client.query("SELECT pg_advisory_unlock_shared(hashtextextended($1,0))",[sourceKey]);
          if (controlsLocked) await client.query("SELECT pg_advisory_unlock_shared($1)",[controlLock]);
          if (targetLocked) await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [key]);
          client.release();
        } catch (error) { client.release(true); throw error; }
      }
    }
    if (reason.startsWith("state-or-version-changed") && (versionRetries.get(key) ?? 0) < 2) {
      versionRetries.set(key,(versionRetries.get(key) ?? 0)+1);
      refs.push(ref);
    }
  }
}
