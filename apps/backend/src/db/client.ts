import { Pool } from "pg";
import type { Config } from "../config/load.js";
export function createPool(config: Config): Pool {
  return new Pool({ connectionString: config.runtime.databaseUrl, max: 8, connectionTimeoutMillis:10_000 });
}
