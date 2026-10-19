import type { Pool } from "pg";
import type { Config } from "../../config/load.js";
import { runCli, pullChat } from "../../integrations/feishu/cli.js";
export async function deliverNotifications(pool: Pool,config: Config) {
  const chatId = config.feishu.notifications.chatId;
  if (!chatId || process.env.SEND_FEISHU !== "1") return;
  const c = await pool.connect();
  try {
    await c.query("SELECT pg_advisory_lock(410141)");
    const {rows} = await c.query("SELECT * FROM notifications WHERE status IN ('pending','sending','uncertain') ORDER BY id LIMIT 20");
    for (const row of rows) {
      const target = row.target_chat_id ?? chatId;
      if (row.status !== "pending") {
        const history = await pullChat(config,target,new Date(row.created_at),new Date());
        const found = history.find(raw => {
          // Outgoing messages are bots; reconciliation deliberately reads their content.
          return JSON.stringify(raw).includes(`[hou_ge:${row.key}]`);
        });
        if (found) {
          await c.query("UPDATE notifications SET status='sent',error='' WHERE id=$1",[row.id]);
        } else {
          await c.query("UPDATE notifications SET status='uncertain',error='Verify remotely; do not auto-resend' WHERE id=$1",[row.id]);
        }
        continue;
      }
      await c.query("UPDATE notifications SET status='sending',target_chat_id=$2 WHERE id=$1",[row.id,target]);
      try {
        const result = await runCli(config,["im","+messages-send","--as","bot",
          "--chat-id",target,"--text",row.text,"--format","json"]) as {data:{message_id?:string}};
        if (!result.data.message_id) throw new Error("No remote message ID");
        await c.query("UPDATE notifications SET status='sent',remote_id=$2 WHERE id=$1",[row.id,result.data.message_id]);
      } catch {
        await c.query("UPDATE notifications SET status='uncertain',error='CLI send result unknown' WHERE id=$1",[row.id]);
      }
    }
  } finally {
    try { await c.query("SELECT pg_advisory_unlock(410141)"); c.release(); }
    catch (error) { c.release(true); throw error; }
  }
}
