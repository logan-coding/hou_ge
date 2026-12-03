import {ConfigStore,redact,featuresFor} from "../config/load.js";
import {createPool} from "../db/client.js";
import {startRequirementsWorker} from "../modules/requirements/index.js";
const store=new ConfigStore(),initial=store.current();
let stop:(()=>Promise<void>)|undefined,requested=false,stopping:Promise<void>|undefined;
const shutdown=async()=>{requested=true;if(stop){stopping??=stop();await stopping;}};
for(const signal of ["SIGINT","SIGTERM"] as const)process.on(signal,()=>{void shutdown().catch(error=>{console.error(redact(initial,error));process.exitCode=1;});});
try {
  stop=await startRequirementsWorker(initial,createPool(initial),()=>{
    const config=store.current();
    if(config.runtime.databaseUrl!==initial.runtime.databaseUrl)throw new Error("Database changed; restart requirements worker");
    if(!featuresFor(config).requirements)throw new Error("Requirements feature disabled; stop worker");
    return config;
  });
  console.log("Requirements worker ready");if(requested)await shutdown();
} catch(error) {console.error(redact(initial,error));process.exitCode=1;}
