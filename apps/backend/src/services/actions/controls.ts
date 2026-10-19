import type { Pool, PoolClient } from "pg";
import type { PrRef } from "@hou-ge/contracts";

// A shared lock spans the final eligibility check and the remote write.
// Pause/exclude obtain the exclusive lock: after they return no pending write can start.
export const controlLock = 410160;
export async function blocked(client: PoolClient, ref: PrRef): Promise<string | undefined> {
  const controls = await client.query("SELECT paused FROM assistant_controls WHERE id=true");
  if (controls.rows[0]?.paused) return "paused";
  const excluded = await client.query(
    "SELECT 1 FROM excluded_prs WHERE owner=$1 AND repo=$2 AND pr_number=$3",
    [ref.owner.toLowerCase(), ref.repo.toLowerCase(), ref.number]);
  return excluded.rowCount ? "excluded" : undefined;
}
export async function changeControl(pool: Pool, change: (client: PoolClient) => Promise<void>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [controlLock]);
    await change(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
