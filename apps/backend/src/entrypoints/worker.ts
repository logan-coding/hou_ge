import { ConfigStore, redact, requirePrConfig } from "../config/load.js";
import { createPool } from "../db/client.js";
import { startWorker } from "../runtime/jobs/worker.js";
import { WorkerAlreadyRunningError } from "../runtime/jobs/worker-lease.js";
const store = new ConfigStore();
const config = requirePrConfig(store.current());
let stop: (() => Promise<void>) | undefined;
let shutdownRequested = false;
let stopping: Promise<void> | undefined;
const shutdown = async () => {
  shutdownRequested = true;
  if (!stop) return;
  stopping ??= stop();
  await stopping;
};
const onSignal = () => {
  void shutdown().catch(error => {
    console.error(redact(config,error));
    process.exitCode = 1;
  });
};
process.on("SIGINT", onSignal);
process.on("SIGTERM", onSignal);
try {
  stop = await startWorker(config,createPool(config),() => {
    const next = store.current();
    if (next.runtime.databaseUrl !== config.runtime.databaseUrl) throw new Error("Database changed; restart worker");
    return requirePrConfig(next);
  });
  if (shutdownRequested) await shutdown();
} catch (error) {
  console.error(redact(config,error));
  if(error instanceof Error && error.cause) console.error(`Startup cause: ${redact(config,error.cause)}`);
  process.exitCode = error instanceof WorkerAlreadyRunningError ? 78 : 1;
}
