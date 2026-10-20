import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,chmod,rm,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fixture,databaseUrl,mgetScript} from "./fixtures.js";
import {startWorker} from "../src/runtime/jobs/worker.js";
import {Pool} from "pg";
for (const source of ["events","search"] as const) test(`real pg-boss plus ${source} subprocess stores a request and produces dry-run, with no external writes`,{skip:!databaseUrl,timeout:30000},async()=>{
 const f=await fixture();const originalFetch=globalThis.fetch;
 const dir=await mkdtemp(join(tmpdir(),"hou-ge-worker-"));const cli=join(dir,"fake-cli");
 let writes=0;let stop:(()=>Promise<void>)|undefined;
 const priorMode=process.env.APPROVE_ENABLED;delete process.env.APPROVE_ENABLED;
 try{
  await writeFile(cli,`#!${process.execPath}\n${mgetScript()}\nif(process.argv.includes("status")){console.log(JSON.stringify({appId:"test",identities:{user:{available:true,scope:"search:message"}}}));}else if(process.argv.includes("+messages-search")){console.log(JSON.stringify({ok:true,identity:"user",data:{messages:[{chat_id:"oc_test",message_id:"om_worker",sender:{id:"ou_test",sender_type:"user"},create_time:new Date().toISOString(),content:"请 approve https://github.com/example/project/pull/123"}],has_more:false}}));}else if(process.argv[2]==="event"){process.stdin.resume();console.error("[event] ready");setTimeout(()=>console.log(JSON.stringify({event:{sender:{sender_type:"user",sender_id:{open_id:"ou_test"}},message:{chat_id:"oc_test",message_id:"om_worker",create_time:String(Date.now()),content:JSON.stringify({text:"请 approve https://github.com/example/project/pull/123"})}}})),50);setInterval(()=>{},1000);}else{console.log(JSON.stringify({ok:true,data:{messages:[]},meta:{pagination:{complete:true}}}));}\n`);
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

test("search exhaustion preserves cursor and partial pages; a complete poll records recovery",
 {skip:!databaseUrl,timeout:60000},async()=>{
 const f=await fixture();const originalFetch=globalThis.fetch;
 const dir=await mkdtemp(join(tmpdir(),"hou-ge-poll-recovery-"));
 const cli=join(dir,"fake-cli"),gate=join(dir,"recover"),attempts=join(dir,"attempts");
 let stop:(()=>Promise<void>)|undefined;
 const priorMode=process.env.APPROVE_ENABLED;delete process.env.APPROVE_ENABLED;
 try{
  await writeFile(cli,`#!${process.execPath}
 ${mgetScript()}
 const fs=require("node:fs");
 if(process.argv.includes("status")){
   console.log(JSON.stringify({appId:"test",identities:{user:{available:true,scope:"search:message"}}}));
 }else if(!process.argv.includes("--page-token")){
   console.log(JSON.stringify({ok:true,identity:"user",data:{messages:[{chat_id:"oc_test",message_id:"om_partial",sender:{id:"ou_test",sender_type:"user"},create_time:new Date().toISOString(),content:"https://github.com/example/project/pull/123"}],has_more:true,page_token:"next"}}));
 }else{
   fs.appendFileSync(${JSON.stringify(attempts)},"1");
   if(!fs.existsSync(${JSON.stringify(gate)})){
     console.error(JSON.stringify({ok:false,error:{type:"network",subtype:"transport",message:"lookup open.feishu.cn: no such host"}}));process.exit(4);
   }
   console.log(JSON.stringify({ok:true,identity:"user",data:{messages:[],has_more:false}}));
 }`);
  await chmod(cli,0o700);
  f.config.feishu.cliPath=cli;f.config.feishu.identity="user";f.config.feishu.messageSource.mode="search";
  f.config.feishu.messageSource.pollIntervalSeconds=1;
  const boundary=new Date(Date.now()-60_000);
  await f.pool.query("INSERT INTO chat_cursors(chat_id,started_at,until_at) VALUES('oc_test',$1,$1)",[boundary]);
  globalThis.fetch=async(input,init)=>{
    assert.ok(String(input).startsWith("https://api.github.com/"));
    assert.notEqual(init?.method,"POST","No external write allowed");
    const data=String(input).endsWith("/user")?{login:"reviewer"}:String(input).includes("/reviews?")?[]:
      {state:"open",merged:false,draft:false,user:{login:"author"},head:{sha:"abc"},title:"Recovery test"};
    return new Response(JSON.stringify(data));
  };
  stop=await startWorker(f.config,f.pool);
  async function waitFor(check:()=>Promise<boolean>,ms=35000){
    const end=Date.now()+ms;
    while(Date.now()<end){if(await check())return;await new Promise(r=>setTimeout(r,100));}
    assert.fail("Timed out waiting for polling state");
  }
  let failed:any;
  await waitFor(async()=>{
    failed=(await f.pool.query("SELECT data FROM runtime_status WHERE id=true")).rows[0]?.data;
    return failed?.feishu?.status==="error";
  });
  assert.equal(failed.feishu.consecutiveFailures,1);
  assert.match(failed.feishu.lastError,/no such host/);
  assert.equal(failed.lastError,undefined,"Poll failure must not populate the generic error");
  assert.equal((await readFile(attempts,"utf8")).length,4);
  assert.equal((await f.pool.query("SELECT until_at FROM chat_cursors WHERE chat_id='oc_test'")).rows[0].until_at.toISOString(),boundary.toISOString());
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM source_messages")).rows[0].n,0);
  await writeFile(gate,"recover");
  let recovered:any;
  await waitFor(async()=>{
    recovered=(await f.pool.query("SELECT data FROM runtime_status WHERE id=true")).rows[0]?.data;
    return recovered?.feishu?.status==="healthy";
  },10000);
  assert.equal(recovered.feishu.consecutiveFailures,0);
  assert.equal(recovered.feishu.lastError,failed.feishu.lastError);
  assert.equal(recovered.feishu.lastErrorAt,failed.feishu.lastErrorAt);
  assert.ok(recovered.feishu.recoveredAt);
  assert.ok(recovered.feishu.lastSuccessAt);
  assert.ok((await f.pool.query("SELECT until_at FROM chat_cursors WHERE chat_id='oc_test'")).rows[0].until_at>boundary);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM source_messages")).rows[0].n,1);
 }finally{
  if(stop)await stop();
  globalThis.fetch=originalFetch;
  if(priorMode===undefined)delete process.env.APPROVE_ENABLED;else process.env.APPROVE_ENABLED=priorMode;
  await rm(dir,{recursive:true,force:true});await f.close(Boolean(stop));
 }
});

test("failed chats do not starve later chats; raw timestamps enforce the exact first-start boundary",
 {skip:!databaseUrl,timeout:30000},async()=>{
 const f=await fixture(),originalFetch=globalThis.fetch;
 const dir=await mkdtemp(join(tmpdir(),"hou-ge-chat-isolation-"));
 const cli=join(dir,"fake-cli"),gate=join(dir,"recover"),calls=join(dir,"calls");
 const prior=process.env.APPROVE_ENABLED;delete process.env.APPROVE_ENABLED;
 let stop:(()=>Promise<void>)|undefined;
 try{
  await writeFile(cli,`#!${process.execPath}
 const fs=require("node:fs");
 if(process.argv.includes("status")){
  console.log(JSON.stringify({appId:"test",identities:{user:{available:true,scope:"search:message"}}}));
 }else if(process.argv[2]==="api"){
  const ids=JSON.parse(process.argv[process.argv.indexOf("--params")+1]).message_ids;
  console.log(JSON.stringify({ok:true,identity:"user",data:{items:ids.map(id=>{
   const time=id==="om_before"?"1792405126000":"1792405135053";
   return {chat_id:"oc_good",message_id:id,create_time:time,update_time:time,deleted:false,
    sender:{id:"ou_test",sender_type:"user"},body:{content:JSON.stringify({text:"https://github.com/example/project/pull/123"})}};
  })}}));
 }else{
  const chat=process.argv[process.argv.indexOf("--chat-id")+1];fs.appendFileSync(${JSON.stringify(calls)},chat+"\\n");
  if(chat==="oc_broken"&&!fs.existsSync(${JSON.stringify(gate)})){
   console.error(JSON.stringify({ok:false,error:{type:"permission",message:"access denied"}}));process.exit(3);
  }
  console.log(JSON.stringify({ok:true,identity:"user",data:{messages:chat==="oc_good"?
   [{message_id:"om_before",create_time:"2026-10-19 18:18"},{message_id:"om_after",create_time:"2026-10-19 18:18"}]:[],has_more:false}}));
 }`);
  await chmod(cli,0o700);f.config.feishu.cliPath=cli;f.config.feishu.identity="user";
  f.config.feishu.messageSource.mode="search";f.config.feishu.messageSource.pollIntervalSeconds=1;
  f.config.feishu.chatIds=["oc_broken","oc_good"];
  const boundary=new Date("2026-10-19T10:18:47Z");
  for(const id of f.config.feishu.chatIds)
   await f.pool.query("INSERT INTO chat_cursors(chat_id,started_at,until_at) VALUES($1,$2,$2)",[id,boundary]);
  globalThis.fetch=async(input,init)=>{
   assert.ok(String(input).startsWith("https://api.github.com/"));assert.notEqual(init?.method,"POST");
   return new Response(JSON.stringify(String(input).endsWith("/user")?{login:"reviewer"}:
    String(input).includes("/reviews?")?[]:{state:"open",merged:false,draft:false,user:{login:"author"},head:{sha:"abc"},title:"Isolation test"}));
  };
  stop=await startWorker(f.config,f.pool);
  async function waitFor(check:()=>Promise<boolean>){
   const deadline=Date.now()+10000;
   while(Date.now()<deadline){if(await check())return;await new Promise(r=>setTimeout(r,100));}
   assert.fail("Timed out waiting for independent chat polling");
  }
  await waitFor(async()=>{
   const state=(await f.pool.query("SELECT data FROM runtime_status WHERE id=true")).rows[0]?.data;
   return state?.feishu?.status==="error";
  });
  assert.match((await f.pool.query("SELECT data FROM runtime_status WHERE id=true")).rows[0].data.feishu.lastError,/oc_broken/);
  const cursors=(await f.pool.query("SELECT chat_id,until_at FROM chat_cursors ORDER BY chat_id")).rows;
  assert.equal(cursors.find(r=>r.chat_id==="oc_broken").until_at.toISOString(),boundary.toISOString());
  assert.ok(cursors.find(r=>r.chat_id==="oc_good").until_at>boundary);
  assert.deepEqual((await f.pool.query("SELECT message_id FROM source_messages")).rows.map(r=>r.message_id),["om_after"]);
  const attempted=(await readFile(calls,"utf8")).trim().split("\n");
  assert.ok(attempted.includes("oc_broken"));assert.ok(attempted.includes("oc_good"));
  await writeFile(gate,"recover");
  await waitFor(async()=>(await f.pool.query("SELECT data FROM runtime_status WHERE id=true")).rows[0]?.data?.feishu?.status==="healthy");
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM source_messages")).rows[0].n,1);
 }finally{
  if(stop)await stop();globalThis.fetch=originalFetch;
  if(prior===undefined)delete process.env.APPROVE_ENABLED;else process.env.APPROVE_ENABLED=prior;
  await rm(dir,{recursive:true,force:true});await f.close(Boolean(stop));
 }
});
