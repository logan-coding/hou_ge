import { ConfigStore, redact } from "../config/load.js";
import { createPool } from "../db/client.js";
import { startWorker } from "../runtime/jobs/worker.js";
const store = new ConfigStore();
const config = store.current();
try {
  const stop = await startWorker(config,createPool(config),() => {
    const next = store.current();
    if (next.runtime.databaseUrl !== config.runtime.databaseUrl) throw new Error("Database changed; restart worker");
    return next;
  });
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await stop();
  };
  process.on("SIGINT", () => { void shutdown(); });
  process.on("SIGTERM", () => { void shutdown(); });
} catch (error) {
  console.error(redact(config,error));
  process.exitCode = 1;
}
