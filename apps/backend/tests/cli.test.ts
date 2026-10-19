import {test,before,after} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,chmod,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {testConfig} from "./fixtures.js";
import {runCli,listen,pullChat,cliEnv} from "../src/integrations/feishu/cli.js";
const originalFetch=globalThis.fetch;
before(()=>{globalThis.fetch=async()=>new Response(JSON.stringify({code:0,tenant_access_token:"fake-tenant-token",expire:7200}));});
after(()=>{globalThis.fetch=originalFetch;});
async function script(body:string){
 const dir=await mkdtemp(join(tmpdir(),"hou-ge-cli-"));const path=join(dir,"fake-cli");
 await writeFile(path,`#!${process.execPath}\n${body}\n`);await chmod(path,0o700);
 return {path,close:()=>rm(dir,{recursive:true,force:true})};
}
test("CLI history rejects incomplete or malformed success payloads",async()=>{
 const config=testConfig();
 for(const data of [{ok:true,data:{messages:[],has_more:true}},{ok:true,data:{}},{ok:false,data:{messages:[]}}]){
  const fake=await script(`console.log(${JSON.stringify(JSON.stringify(data))});`);config.feishu.cliPath=fake.path;
  try{await assert.rejects(pullChat(config,"oc_test",new Date(0),new Date()));}finally{await fake.close();}
 }
 const fake=await script(`if(!process.argv.includes("bot")||process.env.LARKSUITE_CLI_TENANT_ACCESS_TOKEN!=="fake-tenant-token")process.exit(2);console.log(JSON.stringify({ok:true,data:{messages:[]},meta:{pagination:{complete:true}}}));`);
 try{config.feishu.cliPath=fake.path;assert.deepEqual(await pullChat(config,"oc_test",new Date(0),new Date()),[]);}finally{await fake.close();}
});
test("CLI event stdin stays open and abort shuts down the listener",async()=>{
 const config=testConfig();const fake=await script(`process.stdin.resume();process.stdin.on("end",()=>process.exit(9));console.error("[event] ready");console.log(JSON.stringify({message_id:"om_test"}));setInterval(()=>{},1000);`);
 config.feishu.cliPath=fake.path;
 const controller=new AbortController();let seen=0;
 try{await listen(config,async raw=>{assert.equal((raw as {message_id:string}).message_id,"om_test");seen++;controller.abort();},controller.signal);assert.equal(seen,1);}finally{controller.abort();await fake.close();}
});
test("CLI errors redact secrets and bot identity overrides inherited env",async()=>{
 const config=testConfig();const fake=await script(`console.error(process.env.LARKSUITE_CLI_APP_SECRET,process.env.LARKSUITE_CLI_TENANT_ACCESS_TOKEN);process.exit(1);`);config.feishu.cliPath=fake.path;
 try{await assert.rejects(runCli(config,[]),error=>{assert.match((error as Error).message,/REDACTED/);assert.ok(!(error as Error).message.includes(config.feishu.appSecret));assert.ok(!(error as Error).message.includes("fake-tenant-token"));return true;});
  assert.equal(cliEnv(config).LARKSUITE_CLI_DEFAULT_AS,"bot");assert.equal(cliEnv(config).LARKSUITE_CLI_STRICT_MODE,"bot");
 }finally{await fake.close();}
});

test("user search uses local authorization, explicit identity, and all pages",async()=>{
 const config=testConfig();config.feishu.identity="user";config.feishu.messageSource.mode="search";
 const fake=await script(`
 if(process.env.LARKSUITE_CLI_APP_SECRET||process.env.LARKSUITE_CLI_APP_ID||process.env.LARKSUITE_CLI_TENANT_ACCESS_TOKEN)process.exit(3);
 if(process.env.LARKSUITE_CLI_STRICT_MODE!=="user"||process.env.TZ!=="Asia/Shanghai")process.exit(4);
 if(process.argv.includes("status")){console.log(JSON.stringify({appId:"test",identities:{user:{available:true,scope:"search:message"}}}));}
 else {if(!process.argv.includes("user")||!process.argv.includes("+messages-search"))process.exit(5);
 if(process.argv.some(arg=>/\\.\\d{3}Z$/.test(arg)))process.exit(8);
 const second=process.argv.includes("--page-token");console.log(JSON.stringify({ok:true,identity:"user",data:{messages:[{message_id:second?"om_two":"om_one"}],has_more:!second,page_token:second?undefined:"next"}}));}
 `);
 config.feishu.cliPath=fake.path;
 try{assert.deepEqual(await pullChat(config,"oc_test",new Date(0),new Date()),[{message_id:"om_one"},{message_id:"om_two"}]);}
 finally{await fake.close();}
});
test("user search rejects wrong app, expired authorization, incomplete pages and wrong identity",async()=>{
 const config=testConfig();config.feishu.identity="user";config.feishu.messageSource.mode="search";
 for(const status of [{appId:"different",identities:{user:{available:true,scope:"search:message"}}},
 {appId:"test",identities:{user:{available:false,scope:"search:message"}}},
 {appId:"test",identities:{user:{available:true,scope:"im:message:readonly"}}}]){
  const fake=await script(`if(!process.argv.includes("status"))process.exit(7);console.log(${JSON.stringify(JSON.stringify(status))});`);
  config.feishu.cliPath=fake.path;
  try{await assert.rejects(pullChat(config,"oc_test",new Date(0),new Date()),/app differs|authorization unavailable/);}finally{await fake.close();}
 }
 for(const envelope of [
  {ok:true,identity:"user",data:{messages:[],has_more:true}},
  {ok:true,identity:"user",data:{messages:[],has_more:true,page_token:"repeated"}},
  {ok:true,identity:"user",data:{messages:[],has_more:false,notice:"incomplete"}},
  {ok:true,identity:"bot",data:{messages:[],has_more:false}},
  {ok:true,identity:"user",data:{messages:[]}},
  {ok:true,identity:"user",data:{has_more:false}},
 ]){
  const fake=await script(`if(process.argv.includes("status"))console.log(JSON.stringify({appId:"test",identities:{user:{available:true,scope:"search:message"}}}));else console.log(${JSON.stringify(JSON.stringify(envelope))});`);
  config.feishu.cliPath=fake.path;
  try{await assert.rejects(pullChat(config,"oc_test",new Date(0),new Date()),/cursor not advanced/);}finally{await fake.close();}
 }
});
