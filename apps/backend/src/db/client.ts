import { Pool } from "pg";
import type { AppConfig } from "../config/load.js";
export function createPool(config: AppConfig): Pool {
  return new Pool({ connectionString: config.runtime.databaseUrl, max: 8, connectionTimeoutMillis:10_000 });
}
