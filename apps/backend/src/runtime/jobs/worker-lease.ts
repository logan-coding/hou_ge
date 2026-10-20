import type { Pool, PoolClient } from "pg";

export const WORKER_LEASE = 410162;
export class WorkerAlreadyRunningError extends Error {
  constructor() {
    super("Another worker is already running. Use npm run worker:status to inspect it; use npm run worker:restart for a managed restart.");
  }
}

// A worker owns its pool, including when it cannot finish acquiring its lease.
export async function acquireWorkerLease(pool: Pool): Promise<PoolClient> {
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    const result = await client.query(`SELECT pg_try_advisory_lock(${WORKER_LEASE}) AS acquired`);
    if (!result.rows[0].acquired) throw new WorkerAlreadyRunningError();
    await client.query("SELECT set_config('application_name',$1,false)", [`hou-ge-worker:${process.pid}`]);
    return client;
  } catch (error) {
    // Destroy the session so that even a failure after acquisition releases the lock.
    client?.release(true);
    await pool.end();
    throw error;
  }
}
