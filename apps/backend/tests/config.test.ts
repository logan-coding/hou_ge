import { test } from "node:test";
import assert from "node:assert/strict";
import { schema } from "../src/config/load.js";
const sample = {
  schemaVersion:1,
  feishu:{cliPath:"lark-cli",brand:"feishu",identity:"bot",appId:"cli_test",
    appSecret:"not-real",chatIds:["oc_test"],messageSource:{mode:"events",
    pollIntervalSeconds:30,overlapSeconds:120},notifications:{chatId:""}},
  github:{apiBaseUrl:"https://api.github.com",auth:{mode:"token",token:"not-real"},
    repositories:[],syncIntervalSeconds:60},
  runtime:{databaseUrl:"postgres://local/test",host:"127.0.0.1",port:3000,
    webToken:"test-token-with-more-than-24-characters",myName:"测试用户"}
};
test("missing and null repository list allow any; invalid list rejects",() => {
  assert.deepEqual(schema.parse({...sample,github:{...sample.github,repositories:undefined}}).github.repositories,[]);
  assert.deepEqual(schema.parse({...sample,github:{...sample.github,repositories:null}}).github.repositories,[]);
  assert.equal(schema.safeParse({...sample,github:{...sample.github,repositories:["invalid"]}}).success,false);
});
test("empty watched groups and user identity reject",() => {
  assert.equal(schema.safeParse({...sample,feishu:{...sample.feishu,chatIds:[]}}).success,false);
  assert.equal(schema.safeParse({...sample,feishu:{...sample.feishu,identity:"user"}}).success,false);
});
test("repository URLs normalize and deduplicate without silently broadening invalid scope",()=>{
 const config=schema.parse({...sample,github:{...sample.github,repositories:["https://github.com/Example/Project/","EXAMPLE/PROJECT"]}});
 assert.deepEqual(config.github.repositories,["example/project"]);
 for(const value of ["https://evil.example/project","*","example",""]){
  assert.equal(schema.safeParse({...sample,github:{...sample.github,repositories:[value]}}).success,false);
 }
});
test("config initialization preserves credentials and generates one private web token",async()=>{
 const {mkdtemp,writeFile,readFile,stat,rm}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");const {join,resolve}=await import("node:path");
 const {execFile}=await import("node:child_process");const {promisify}=await import("node:util");
 const {root}=await import("../src/config/load.js");
 const dir=await mkdtemp(join(tmpdir(),"hou-ge-config-"));const path=join(dir,"config.json");
 const run=promisify(execFile);
 try{
  await writeFile(path,JSON.stringify({feishu:{appSecret:"preserved-fake"},github:{auth:{token:"preserved-fake-token"}}}));
  const args=[resolve(root,"node_modules/tsx/dist/cli.mjs"),resolve(root,"apps/backend/src/entrypoints/init-config.ts")];
  const options={env:{...process.env,HOU_GE_CONFIG:path}};
  await run(process.execPath,args,options);const first=JSON.parse(await readFile(path,"utf8"));
  assert.equal(first.feishu.appSecret,"preserved-fake");assert.equal(first.github.auth.token,"preserved-fake-token");assert.ok(first.runtime.webToken.length>=24);assert.equal(first.runtime.port,18317);
  assert.equal((await stat(path)).mode&0o777,0o600);
  await run(process.execPath,args,options);assert.equal(JSON.parse(await readFile(path,"utf8")).runtime.webToken,first.runtime.webToken);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test("invalid JSON errors never include raw configuration snippets",async()=>{
 const {loadConfig}=await import("../src/config/load.js");const {mkdtemp,writeFile,rm}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");const {join}=await import("node:path");const prior=process.env.HOU_GE_CONFIG;
 const dir=await mkdtemp(join(tmpdir(),"hou-ge-invalid-"));const path=join(dir,"config.json");
 try{await writeFile(path,'{"token":"do-not-print-this",broken}');process.env.HOU_GE_CONFIG=path;assert.throws(loadConfig,error=>{assert.ok(!(error as Error).message.includes("do-not-print-this"));return true;});}
 finally{if(prior===undefined)delete process.env.HOU_GE_CONFIG;else process.env.HOU_GE_CONFIG=prior;await rm(dir,{recursive:true,force:true});}
});
test("user identity requires search; bot cannot silently use user search",()=>{
 const feishu={...sample.feishu,identity:"user",messageSource:{...sample.feishu.messageSource,mode:"search"}};
 assert.equal(schema.safeParse({...sample,feishu}).success,true);
 assert.equal(schema.safeParse({...sample,feishu:{...feishu,identity:"bot"}}).success,false);
 assert.equal(schema.safeParse({...sample,feishu:{...feishu,messageSource:{...feishu.messageSource,mode:"polling"}}}).success,false);
});
test("v2 requirements-only mode needs no Feishu/GitHub credentials and remains safely redacted",async()=>{
 const {schemaV2,featuresFor,requirePrConfig,redact}=await import("../src/config/load.js");
 const config=schemaV2.parse({schemaVersion:2,features:{prApproval:false,requirements:true},runtime:sample.runtime});
 assert.deepEqual(featuresFor(config),{prApproval:false,requirements:true});
 assert.equal(schemaV2.safeParse({...config,feishu:{appSecret:""},github:{auth:{token:""}}}).success,true);
 assert.throws(()=>requirePrConfig(config),/not enabled/);
 assert.ok(!redact(config,`value=${sample.runtime.webToken}`).includes(sample.runtime.webToken));
 assert.equal(schemaV2.safeParse({...config,features:{prApproval:true,requirements:true}}).success,false);
 assert.deepEqual(featuresFor(schema.parse(sample)),{prApproval:true,requirements:false});
});
test("explicit process opt-in enables requirements without changing a v1 configuration",async()=>{
 const {loadConfig,featuresFor}=await import("../src/config/load.js");
 const {mkdtemp,writeFile,readFile,rm}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");const {join}=await import("node:path");
 const previousConfig=process.env.HOU_GE_CONFIG,previousOverride=process.env.HOU_GE_ENABLE_REQUIREMENTS;
 const dir=await mkdtemp(join(tmpdir(),"hou-ge-feature-")),path=join(dir,"config.json");
 try {
  const original=JSON.stringify(sample);await writeFile(path,original);process.env.HOU_GE_CONFIG=path;
  delete process.env.HOU_GE_ENABLE_REQUIREMENTS;
  assert.deepEqual(featuresFor(loadConfig()),{prApproval:true,requirements:false});
  process.env.HOU_GE_ENABLE_REQUIREMENTS="1";
  const combined=loadConfig();
  assert.equal(combined.schemaVersion,2);
  assert.deepEqual(featuresFor(combined),{prApproval:true,requirements:true});
  assert.equal(await readFile(path,"utf8"),original);
  delete process.env.HOU_GE_ENABLE_REQUIREMENTS;
  assert.deepEqual(featuresFor(loadConfig()),{prApproval:true,requirements:false});
  process.env.HOU_GE_ENABLE_REQUIREMENTS="0";
  assert.deepEqual(featuresFor(loadConfig()),{prApproval:true,requirements:false});
  process.env.HOU_GE_ENABLE_REQUIREMENTS="invalid";
  assert.throws(loadConfig,/HOU_GE_ENABLE_REQUIREMENTS/);
  await writeFile(path,JSON.stringify({schemaVersion:2,features:{prApproval:false,requirements:false},runtime:sample.runtime}));
  process.env.HOU_GE_ENABLE_REQUIREMENTS="1";
  assert.throws(loadConfig,/Requirements disabled in v2 configuration/);
  process.env.HOU_GE_ENABLE_REQUIREMENTS="0";
  assert.deepEqual(featuresFor(loadConfig()),{prApproval:false,requirements:false});
  await writeFile(path,JSON.stringify({schemaVersion:2,features:{prApproval:false,requirements:true},runtime:sample.runtime}));
  process.env.HOU_GE_ENABLE_REQUIREMENTS="1";
  assert.deepEqual(featuresFor(loadConfig()),{prApproval:false,requirements:true});
 } finally {
  if(previousConfig===undefined)delete process.env.HOU_GE_CONFIG;else process.env.HOU_GE_CONFIG=previousConfig;
  if(previousOverride===undefined)delete process.env.HOU_GE_ENABLE_REQUIREMENTS;else process.env.HOU_GE_ENABLE_REQUIREMENTS=previousOverride;
  await rm(dir,{recursive:true,force:true});
 }
});
