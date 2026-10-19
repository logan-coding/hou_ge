import { ConfigStore,redact } from "../config/load.js";
import { createPool } from "../db/client.js";
import { buildApp } from "../api/app.js";
const store=new ConfigStore();
const config=store.current();
const pool=createPool(config);
const app=buildApp(pool,()=> {
  const next=store.current();
  if(next.runtime.databaseUrl!==config.runtime.databaseUrl)throw new Error("Database changed; restart API");
  return next;
});
try {
  await app.listen({host:config.runtime.host,port:config.runtime.port});
  console.log(`API listening on ${config.runtime.host}:${config.runtime.port}`);
  let stopping=false;
  const shutdown=async()=>{if(stopping)return;stopping=true;await app.close();await pool.end();};
  process.on("SIGINT",()=>{void shutdown();});
  process.on("SIGTERM",()=>{void shutdown();});
} catch(error) {console.error(redact(config,error));await app.close();await pool.end();process.exitCode=1;}
