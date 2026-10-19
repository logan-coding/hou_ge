import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,chmod,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fixture,databaseUrl} from "./fixtures.js";
import {startWorker} from "../src/runtime/jobs/worker.js";
import {Pool} from "pg";
for (const source of ["events","search"] as const) test(`real pg-boss plus ${source} subprocess stores a request and produces dry-run, with no external writes`,{skip:!databaseUrl,timeout:30000},async()=>{
 const f=await fixture();const originalFetch=globalThis.fetch;
 const dir=await mkdtemp(join(tmpdir(),"hou-ge-worker-"));const cli=join(dir,"fake-cli");
 let writes=0;let stop:(()=>Promise<void>)|undefined;
 const priorMode=process.env.APPROVE_ENABLED;delete process.env.APPROVE_ENABLED;
 try{
  await writeFile(cli,`#!${process.execPath}\nif(process.argv.includes("status")){console.log(JSON.stringify({appId:"test",identities:{user:{available:true,scope:"search:message"}}}));}else if(process.argv.includes("+messages-search")){console.log(JSON.stringify({ok:true,identity:"user",data:{messages:[{chat_id:"oc_test",message_id:"om_worker",sender:{id:"ou_test",sender_type:"user"},create_time:new Date().toISOString(),content:"请 approve https://github.com/example/project/pull/123"}],has_more:false}}));}else if(process.argv[2]==="event"){process.stdin.resume();console.error("[event] ready");setTimeout(()=>console.log(JSON.stringify({event:{sender:{sender_type:"user",sender_id:{open_id:"ou_test"}},message:{chat_id:"oc_test",message_id:"om_worker",create_time:String(Date.now()),content:JSON.stringify({text:"请 approve https://github.com/example/project/pull/123"})}}})),50);setInterval(()=>{},1000);}else{console.log(JSON.stringify({ok:true,data:{messages:[]},meta:{pagination:{complete:true}}}));}\n`);
  await chmod(cli,0o700);f.config.feishu.cliPath=cli;f.config.feishu.messageSource.mode=source;f.config.feishu.identity=source==="search"?"user":"bot";f.config.feishu.messageSource.pollIntervalSeconds=1;
  globalThis.fetch=async(input,init)=>{
   const url=String(input);
   if(url==="https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal")return new Response(JSON.stringify({code:0,tenant_access_token:"fake-tenant-token",expire:7200}));
   assert.ok(url.startsWith("https://api.github.com/"));
   if(init?.method==="POST"){writes++;throw new Error("Unexpected external write");}
   const data=url.endsWith("/user")?{login:"reviewer"}:url.includes("/reviews?")?[]:{state:"open",merged:false,draft:false,user:{login:"author"},head:{sha:"abc"},title:"Worker test"};
   return new Response(JSON.stringify(data),{status:200});
  };
  stop=await startWorker(f.config,f.pool);
  const deadline=Date.now()+15000;let row;
  while(Date.now()<deadline){row=(await f.pool.query("SELECT * FROM pr_actions LIMIT 1")).rows[0];if(row)break;await new Promise(resolve=>setTimeout(resolve,100));}
  assert.equal(row?.status,"dry-run");assert.equal(writes,0);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM source_messages")).rows[0].n,1);
  assert.ok((await f.pool.query("SELECT count(*)::int AS n FROM outbox WHERE sent_at IS NOT NULL")).rows[0].n>=1);
  const second=new Pool({connectionString:databaseUrl});
  try{await assert.rejects(startWorker(f.config,second),/already running/);}finally{await second.end();}
 }finally{
  if(stop)await stop();
  globalThis.fetch=originalFetch;if(priorMode===undefined)delete process.env.APPROVE_ENABLED;else process.env.APPROVE_ENABLED=priorMode;
  await rm(dir,{recursive:true,force:true});
  await f.close(Boolean(stop));
 }
});
