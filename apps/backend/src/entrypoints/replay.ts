import { loadConfig, requirePrConfig } from "../config/load.js";
import { createPool } from "../db/client.js";
const index = process.argv.indexOf("--message-id");
const messageId = index >= 0 ? process.argv[index+1] : "";
if (!messageId?.startsWith("om_")) throw new Error("Usage: npm run replay -- --message-id om_xxx");
const pool = createPool(requirePrConfig(loadConfig()));
try {
  const found = await pool.query("SELECT id FROM source_messages WHERE message_id=$1",[messageId]);
  if (!found.rowCount) throw new Error("No stored source message with this ID");
  for (const row of found.rows) {
    for (const job of ["pr.process"]) {
      await pool.query("INSERT INTO outbox(job_name,payload) VALUES($1,$2)",
        [job,JSON.stringify({eventId:row.id})]);
    }
  }
  console.log("Stored request requeued; worker's LIVE/DRY-RUN mode controls execution.");
} finally { await pool.end(); }
