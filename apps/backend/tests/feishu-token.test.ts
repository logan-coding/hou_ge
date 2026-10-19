import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {testConfig} from "./fixtures.js";
import {tenantToken,tokenRefreshDelay} from "../src/integrations/feishu/token.js";
function config(){const c=testConfig();c.feishu.appId=randomUUID();return c;}
test("bot token acquisition coalesces concurrent calls and caches until early refresh",async()=>{
 const c=config();const originalFetch=globalThis.fetch;const originalNow=Date.now;let now=originalNow();let calls=0;
 Date.now=()=>now;
 globalThis.fetch=async(input,init)=>{
  calls++;assert.equal(String(input),"https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal");
  assert.equal(init?.method,"POST");assert.deepEqual(JSON.parse(String(init?.body)),{app_id:c.feishu.appId,app_secret:c.feishu.appSecret});
  return new Response(JSON.stringify({code:0,tenant_access_token:`token-${calls}`,expire:300}));
 };
 try{
  assert.deepEqual(await Promise.all([tenantToken(c),tenantToken(c)]),["token-1","token-1"]);assert.equal(calls,1);
  assert.equal(await tenantToken(c),"token-1");assert.equal(tokenRefreshDelay(c),180000);
  now+=181000;assert.equal(await tenantToken(c),"token-2");assert.equal(calls,2);
 }finally{globalThis.fetch=originalFetch;Date.now=originalNow;}
});
test("credential rotation gets a new token without reusing the prior identity cache",async()=>{
 const c=config();const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>new Response(JSON.stringify({code:0,tenant_access_token:`token-${++calls}`,expire:7200}));
 try{assert.equal(await tenantToken(c),"token-1");c.feishu.appSecret="rotated";assert.equal(await tenantToken(c),"token-2");assert.equal(tokenRefreshDelay(c),30*60_000);}finally{globalThis.fetch=original;}
});
test("rejected or malformed token responses fail closed without exposing provider payload",async()=>{
 const original=globalThis.fetch;
 try{
  for(const data of [{code:10003,msg:"secret-should-not-appear"},{code:0,expire:7200},{code:0,tenant_access_token:"bad",expire:-1}]){
   globalThis.fetch=async()=>new Response(JSON.stringify(data));
   await assert.rejects(tenantToken(config()),error=>{assert.ok(!(error as Error).message.includes("secret-should-not-appear"));return true;});
  }
 }finally{globalThis.fetch=original;}
});
test("failed acquisition is retryable after credentials or network recover",async()=>{
 const c=config();const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{if(++calls===1)throw new Error("network unavailable");return new Response(JSON.stringify({code:0,tenant_access_token:"recovered",expire:7200}));};
 try{await assert.rejects(tenantToken(c));assert.equal(await tenantToken(c),"recovered");}finally{globalThis.fetch=original;}
});
