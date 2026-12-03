import { loadConfig, requirePrConfig } from "../config/load.js";
import { createPool } from "../db/client.js";
import { generateReport } from "../services/reports/generate.js";
const kind = process.argv[2] ?? "daily";
if (!["daily","weekly","monthly"].includes(kind)) throw new Error("Usage: npm run report -- daily|weekly|monthly [--previous]");
const config = requirePrConfig(loadConfig());
const pool = createPool(config);
try {
  const report = await generateReport(pool,config,kind as "daily"|"weekly"|"monthly",process.argv.includes("--previous"));
  console.log(`Report saved: ${report.id}; range ${report.start_at.toISOString()} to ${report.end_at.toISOString()}`);
} finally { await pool.end(); }
