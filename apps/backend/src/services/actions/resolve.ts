import type { Pool } from "pg";
import type { GitHubPort } from "../../integrations/github/client.js";
import { currentApproval } from "../../agents/pr-approval/rules.js";
export async function resolveAction(pool: Pool, github: GitHubPort, id: number, confirmedNotSent = false) {
  const client = await pool.connect();
  let key: string | undefined;
  try {
    const initial = (await client.query("SELECT * FROM pr_actions WHERE id=$1",[id])).rows[0];
    if (!initial) throw new Error("Action not found");
    key = `${initial.owner}/${initial.repo}#${initial.pr_number}:${initial.login}`.toLowerCase();
    await client.query("SELECT pg_advisory_lock(hashtextextended($1,0))",[key]);
    const action = (await client.query("SELECT * FROM pr_actions WHERE id=$1",[id])).rows[0];
    if (action.login.toLowerCase() !== github.login.toLowerCase()) throw new Error("Execution identity changed");
    if (!["executing","uncertain"].includes(action.status)) throw new Error("Action is not unresolved");
    const ref = {owner:action.owner,repo:action.repo,number:action.pr_number};
    const review = currentApproval(await github.reviews(ref),github.login,action.head_sha);
    if (review) {
      await client.query("UPDATE pr_actions SET status='approved',review_id=$2,reason='verified remotely',processed_at=now(),updated_at=now() WHERE id=$1",[id,review.id]);
      return "approved";
    }
    if (confirmedNotSent) {
      await client.query("UPDATE pr_actions SET status='failed',reason='user verified write was not sent',updated_at=now() WHERE id=$1",[id]);
      return "failed";
    }
    return "uncertain";
  } finally {
    try {
      if (key) await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[key]);
      client.release();
    } catch (error) { client.release(true); throw error; }
  }
}
