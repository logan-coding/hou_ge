import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { loadConfig, requirePrConfig, redact, root, type Config } from "../config/load.js";
import { createPool } from "../db/client.js";
import { WORKER_LEASE } from "../runtime/jobs/worker-lease.js";
import { launchEnvironment, renderLaunchAgent, selectMode, servicePaths, serviceSettingsSchema, type ServiceSettings } from "../runtime/worker-service-config.js";
import { WorkerServiceControl, type ServiceProcess, type WorkerSnapshot } from "../runtime/worker-service-control.js";

const run = promisify(execFile);
const home = homedir();
const paths = servicePaths(root,home,process.getuid?.() ?? 0);
let config:Config | undefined;

async function loadSettings() {
  try {
    const settings=serviceSettingsSchema.parse(JSON.parse(await readFile(paths.settings,"utf8")));
    if(settings.root!==root) throw new Error("Worker settings belong to another checkout; reinstall the service.");
    return settings;
  } catch(error) {
    if((error as NodeJS.ErrnoException).code==="ENOENT") return undefined;
    throw error;
  }
}
async function loaded():Promise<ServiceProcess|null> {
  let output:string;
  try {output=(await run("/bin/launchctl",["print",paths.target])).stdout;}
  catch(error) {
    if((error as {code?:number}).code===113) return null;
    throw new Error("Cannot inspect the user LaunchAgent. Run this command as the logged-in macOS user.");
  }
  const pid=output.match(/^\s*pid = (\d+)\s*$/m);
  return {state:output.match(/^\s*state = (.+)$/m)?.[1] ?? "registered",
    ...(pid ? {pid:Number(pid[1])} : {}),
    lastExit:output.match(/^\s*last exit code = (.+)$/m)?.[1]};
}
async function database():Promise<WorkerSnapshot> {
  config=requirePrConfig(loadConfig());
  const pool=createPool(config);
  try {
    const locks=await pool.query(`SELECT a.pid AS "dbPid",a.application_name AS "applicationName"
      FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
      WHERE l.locktype='advisory' AND l.classid=0 AND l.objid=${WORKER_LEASE}
        AND l.objsubid=1 AND l.granted
        AND l.database=(SELECT oid FROM pg_database WHERE datname=current_database())`);
    const runtime=await pool.query("SELECT data FROM runtime_status WHERE id=true");
    return {lease:locks.rows[0] ?? null,runtime:runtime.rows[0]?.data ?? null};
  } finally {await pool.end();}
}
function alive(pid:number) {
  try {process.kill(pid,0);return true;}
  catch(error) {
    if((error as NodeJS.ErrnoException).code==="ESRCH")return false;
    throw error;
  }
}
async function atomicWrite(path:string,text:string) {
  const temporary=`${path}.${process.pid}.tmp`;
  try {
    await writeFile(temporary,text,{mode:0o600,flag:"wx"});
    await rename(temporary,path);
    await chmod(path,0o600);
  } finally {await rm(temporary,{force:true});}
}
async function executable(name:string) {
  const candidates=isAbsolute(name) || name.includes("/") ? [resolve(root,name)] :
    (process.env.PATH ?? "").split(delimiter).filter(Boolean).map(dir=>join(dir,name));
  for(const path of candidates) {
    try {await access(path,constants.X_OK);return path;} catch {}
  }
  throw new Error("Configured Feishu CLI is not executable; fix feishu.cliPath or PATH before installing.");
}
async function install(dryRun:boolean) {
  if(!dryRun && await loaded()) throw new Error("Stop the managed worker before reinstalling or changing its mode: npm run worker:stop");
  const saved=await loadSettings();
  const configPath=resolve(root,process.env.HOU_GE_CONFIG ?? saved?.configPath ?? "config/integrations.local.json");
  process.env.HOU_GE_CONFIG=configPath;
  config=requirePrConfig(loadConfig());
  const nodePath=process.execPath;
  const version=(await run(nodePath,["--version"])).stdout.trim();
  if(!version.startsWith("v24."))throw new Error("Install using Node.js 24. Run nvm use first.");
  const settings:ServiceSettings={
    version:1,root,nodePath,configPath,cliDirectory:dirname(await executable(config.feishu.cliPath)),
    approveEnabled:selectMode("APPROVE_ENABLED",process.env.APPROVE_ENABLED,saved?.approveEnabled),
    sendFeishu:selectMode("SEND_FEISHU",process.env.SEND_FEISHU,saved?.sendFeishu)
  };
  await mkdir(paths.directory,{recursive:true,mode:0o700});
  const preview=join(paths.directory,"LaunchAgent.preview.plist");
  await atomicWrite(preview,renderLaunchAgent(settings,home,process.getuid!()));
  await run("/usr/bin/plutil",["-lint",preview]);
  // Credentials remain in the existing local integration file / native CLI store.
  if(!dryRun) {
    await mkdir(dirname(paths.plist),{recursive:true});
    await atomicWrite(paths.settings,JSON.stringify(settings,null,2)+"\n");
    await atomicWrite(paths.plist,await readFile(preview,"utf8"));
  }
  console.log(`${dryRun ? "Preview validated" : "Installed"}: ${dryRun ? preview : paths.plist}`);
  console.log(`Node=${version}, approval=${settings.approveEnabled==="1" ? "LIVE" : "DRY-RUN"}, Feishu notifications=${settings.sendFeishu==="1" ? "ON" : "OFF"}`);
  if(!dryRun)console.log("Run npm run worker:start. Future starts use these saved modes; terminal environment changes do not override them.");
}
async function status() {
  const service=await loaded();
  const settings=await loadSettings();
  console.log(`LaunchAgent: ${service ? service.state : "not loaded"}${service?.pid ? `, PID=${service.pid}` : ""}`);
  if(service?.lastExit)console.log(`Last exit: ${service.lastExit}`);
  if(settings) console.log(`Saved mode: approval=${settings.approveEnabled==="1" ? "LIVE" : "DRY-RUN"}, Feishu notifications=${settings.sendFeishu==="1" ? "ON" : "OFF"}`);
  else console.log("Service settings: not installed");
  const snapshot=await database();
  console.log(`Database worker lease: ${snapshot.lease ? `held, DB PID=${snapshot.lease.dbPid}, application=${snapshot.lease.applicationName || "(unmanaged/legacy)"}` : "free"}`);
  const r=snapshot.runtime;
  const currentRuntime=Boolean(service?.pid && r?.pid===service.pid &&
    snapshot.lease?.applicationName===`hou-ge-worker:${service.pid}`);
  console.log(`Current managed worker: ${!service ? "stopped" : !currentRuntime || !r?.ready ? "starting / waiting for readiness" : Date.now()-Date.parse(r.heartbeat ?? "")<90_000 ? "ready" : "heartbeat stale"}`);
  if(r) {
    const age=Math.round((Date.now()-Date.parse(r.heartbeat ?? ""))/1000);
    console.log(`Last runtime: PID=${r.pid ?? "legacy"}, ready=${r.ready ?? "unknown"}, approval=${r.mode ?? "unknown"}, Feishu notifications=${r.sendFeishu===undefined ? "unknown" : r.sendFeishu ? "ON" : "OFF"}`);
    console.log(`Heartbeat: ${r.heartbeat ?? "none"} (${Number.isFinite(age) ? `${age}s ago; ${age<90 ? "fresh" : "STALE"}` : "unknown age"})`);
    console.log(`Feishu: ${r.feishu?.status ?? "unknown"}, last success=${r.feishu?.lastSuccessAt ?? "none"}`);
    if(!currentRuntime)console.log("The runtime above is historical and does not describe the current managed process.");
  }
  if(snapshot.lease && (!service?.pid || snapshot.lease.applicationName!==`hou-ge-worker:${service.pid}`))
    console.log("The lease belongs to another foreground/container/checkout worker; this command will not stop that process.");
  console.log(`Logs: ${paths.stdout} / ${paths.stderr}`);
}

async function main() {
  if(process.platform!=="darwin")throw new Error("These worker management commands require macOS. Use start:worker or Docker Compose on other systems.");
  const [command,...options]=process.argv.slice(2).filter(value=>value!=="--");
  if(!["install","start","stop","restart","status","logs","uninstall"].includes(command) ||
    options.some(value=>value!=="--dry-run") || (options.length && command!=="install"))
    throw new Error("Usage: worker-service.ts install [--dry-run] | start | stop | restart | status | logs | uninstall");
  if(command==="install")return install(options.includes("--dry-run"));
  const settings=await loadSettings();
  if(settings)process.env.HOU_GE_CONFIG=settings.configPath;
  if(command==="status")return status();
  if(command==="logs") {
    await mkdir(paths.directory,{recursive:true,mode:0o700});
    for(const path of [paths.stdout,paths.stderr])await writeFile(path,"",{flag:"a",mode:0o600});
    const tail=spawn("/usr/bin/tail",["-n","80","-F",paths.stdout,paths.stderr],{stdio:"inherit"});
    for(const signal of ["SIGINT","SIGTERM"] as const)process.on(signal,()=>{tail.kill(signal);});
    await new Promise<void>((resolve,reject)=>{tail.once("error",reject);tail.once("exit",()=>resolve());});
    return;
  }
  const control=new WorkerServiceControl({
    loaded,database,alive,now:Date.now,sleep:()=>new Promise(resolve=>setTimeout(resolve,1000)),
    load:async()=>{
      if(!settings)throw new Error("Install first: APPROVE_ENABLED=0 SEND_FEISHU=0 npm run worker:install");
      await access(settings.nodePath,constants.X_OK);
      await access(paths.plist);
      const environment=launchEnvironment(settings,home);
      await run(settings.nodePath,["-e",""],{env:environment});
      await run("/bin/launchctl",["enable",paths.target]);
      try {await run("/bin/launchctl",["bootstrap",paths.domain,paths.plist]);}
      catch(error) {if(!await loaded())throw error;}
    },
    unload:async()=>{
      await run("/bin/launchctl",["disable",paths.target]);
      if(await loaded()) await run("/bin/launchctl",["bootout",paths.target]);
    }
  });
  if(command==="stop" || command==="uninstall") {
    await control.stop();
    if(command==="uninstall") {
      await rm(paths.plist,{force:true});
      await rm(paths.settings,{force:true});
      console.log("LaunchAgent uninstalled. Logs and business data retained.");
    } else console.log("Managed worker stopped; login startup disabled until worker:start.");
    return;
  }
  const service=command==="restart" ? await control.restart() : await control.start();
  console.log(`Worker ready, PID=${service.pid}.`);
  await status();
}
try {await main();}
catch(error) {
  console.error(config ? redact(config,error) : error instanceof Error ? error.message : "Worker service command failed");
  process.exitCode=1;
}
