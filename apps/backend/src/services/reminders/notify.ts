import type { Pool } from "pg";
import type { Config } from "../../config/load.js";
import { runCli, pullChat } from "../../integrations/feishu/cli.js";
type Ports={send:typeof runCli;pull:typeof pullChat};
const MAX_CHECKS=8;
export async function deliverNotifications(pool: Pool,config: Config,ports:Ports={send:runCli,pull:pullChat}) {
  const chatId = config.feishu.notifications.chatId;
  if (!chatId || process.env.SEND_FEISHU !== "1") return;
  const c = await pool.connect();
  try {
    await c.query("SELECT pg_advisory_lock(410141)");
    // First delivery and reconciliation have separate budgets: stale unknown
    // results must not permanently occupy the pending delivery window.
    const pending = (await c.query("SELECT * FROM notifications WHERE status='pending' ORDER BY id LIMIT 20")).rows;
    for (const row of pending) {
      const target = row.target_chat_id ?? chatId;
      await c.query("UPDATE notifications SET status='sending',target_chat_id=$2 WHERE id=$1",[row.id,target]);
      try {
        const result = await ports.send(config,["im","+messages-send","--as","bot",
          "--chat-id",target,"--text",row.text,"--format","json"]) as {data:{message_id?:string}};
        if (!result.data.message_id) throw new Error("No remote message ID");
        await c.query("UPDATE notifications SET status='sent',remote_id=$2 WHERE id=$1",[row.id,result.data.message_id]);
      } catch {
        await c.query("UPDATE notifications SET status='uncertain',error='CLI send result unknown',next_check_at=now() WHERE id=$1",[row.id]);
      }
    }
    const checks=(await c.query(`SELECT * FROM notifications WHERE status IN ('sending','uncertain')
      AND (next_check_at IS NULL OR next_check_at<=now()) ORDER BY next_check_at NULLS FIRST,id LIMIT 20`)).rows;
    for(const row of checks) {
      // An old unknown record without a persisted destination cannot safely be
      // reconciled against the currently configured (possibly changed) chat.
      if(!row.target_chat_id) {
        await c.query("UPDATE notifications SET status='manual_review',error='Unknown original target; verify manually',next_check_at=NULL WHERE id=$1",[row.id]);
        continue;
      }
      let found=false,error="Verify remotely; do not auto-resend";
      try {
        const history=await ports.pull(config,row.target_chat_id,new Date(row.created_at),new Date());
        found=history.some(raw=>JSON.stringify(raw).includes(`[hou_ge:${row.key}]`));
      } catch {error="History check failed; verify remotely; do not auto-resend";}
      if(found) {
        await c.query("UPDATE notifications SET status='sent',error='',next_check_at=NULL WHERE id=$1",[row.id]);
      } else {
        const attempts=Number(row.check_attempts)+1,manual=attempts>=MAX_CHECKS;
        const delay=Math.min(3600,60*2**Math.min(attempts-1,6));
        await c.query(`UPDATE notifications SET status=$2,error=$3,check_attempts=$4,
          next_check_at=CASE WHEN $5::boolean THEN NULL ELSE now()+$6*interval '1 second' END WHERE id=$1`,
          [row.id,manual?"manual_review":"uncertain",error,attempts,manual,delay]);
      }
    }
  } finally {
    try { await c.query("SELECT pg_advisory_unlock(410141)"); c.release(); }
    catch (error) { c.release(true); throw error; }
  }
}
