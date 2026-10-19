import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { loadConfig, root } from "../config/load.js";
import { createPool } from "../db/client.js";
const pool = createPool(loadConfig());
const client = await pool.connect();
try {
  await client.query("SELECT pg_advisory_lock(410164)");
  await client.query("CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  const dir = resolve(root, "apps/backend/migrations");
  for (const name of (await readdir(dir)).filter(v => v.endsWith(".sql")).sort()) {
    const exists = await client.query("SELECT 1 FROM schema_migrations WHERE name=$1", [name]);
    if (exists.rowCount) continue;
    await client.query("BEGIN");
    try {
      await client.query(await readFile(resolve(dir, name), "utf8"));
      await client.query("INSERT INTO schema_migrations(name) VALUES($1)", [name]);
      await client.query("COMMIT");
      console.log(`Applied ${name}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
} finally {
  try { await client.query("SELECT pg_advisory_unlock(410164)"); }
  finally { client.release(); await pool.end(); }
}
