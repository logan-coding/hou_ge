import {loadConfig,requirePrConfig,redact} from "../config/load.js";
import {createPool} from "../db/client.js";
import {GitHub} from "../integrations/github/client.js";
import {resolveAction} from "../services/actions/resolve.js";
const id=Number(process.argv[2]);
if(!Number.isSafeInteger(id)||id<=0)throw new Error("Usage: npm run resolve-action -- ID [--confirmed-not-sent]");
const config=requirePrConfig(loadConfig());
const pool=createPool(config);
try {
  const github=new GitHub(config);
  await github.initialize();
  console.log(await resolveAction(pool,github,id,process.argv.includes("--confirmed-not-sent")));
} catch(error) { console.error(redact(config,error));process.exitCode=1; }
finally {await pool.end();}
