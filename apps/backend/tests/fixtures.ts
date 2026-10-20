import { Pool } from "pg";
import { readFile,readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { schema,root } from "../src/config/load.js";
import type { GitHubPort,Review,Pull } from "../src/integrations/github/client.js";
export const databaseUrl=process.env.TEST_DATABASE_URL;
// A fixed original-API snapshot lets search subprocess tests distinguish repeat
// delivery from an actual message edit.
export function mgetScript() {
  return `
if(process.argv[2]==="api"){
 const fs=require("node:fs"),path=process.argv[1]+".created";
 const time=fs.existsSync(path)?fs.readFileSync(path,"utf8"):String(Date.now());
 fs.writeFileSync(path,time);
 const ids=JSON.parse(process.argv[process.argv.indexOf("--params")+1]).message_ids;
 console.log(JSON.stringify({ok:true,identity:"user",data:{items:ids.map(id=>({
  message_id:id,chat_id:"oc_test",create_time:time,update_time:time,deleted:false,
  sender:{id:"ou_test",sender_type:"user"},
  body:{content:JSON.stringify({text:"https://github.com/example/project/pull/123"})}
 }))}}));process.exit(0);
}
`;
}
export function testConfig() {
  return schema.parse({schemaVersion:1,
    feishu:{cliPath:"unused",brand:"feishu",identity:"bot",appId:"test",appSecret:"fake-secret",
      chatIds:["oc_test"],messageSource:{mode:"polling",pollIntervalSeconds:30,overlapSeconds:120},notifications:{chatId:""}},
    github:{apiBaseUrl:"https://api.github.com",auth:{mode:"token",token:"fake-token"},repositories:[],syncIntervalSeconds:60},
    runtime:{databaseUrl:databaseUrl??"postgres://local/hou_ge_test",host:"127.0.0.1",port:3000,webToken:"fake-web-token-at-least-24-characters",myName:"测试"}});
}
export async function fixture() {
  if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith("_test")) throw new Error("Use a dedicated _test database");
  const admin=new Pool({connectionString:databaseUrl});
  const name="test_"+randomUUID().replaceAll("-","");
  await admin.query(`CREATE SCHEMA ${name}`);
  const pool=new Pool({connectionString:databaseUrl,options:`-c search_path=${name}`,max:8});
  try {
    for (const file of (await readdir(resolve(root,"apps/backend/migrations"))).filter(v=>v.endsWith(".sql")).sort()) {
      await pool.query(await readFile(resolve(root,"apps/backend/migrations",file),"utf8"));
    }
  }catch(error){await pool.end();await admin.query(`DROP SCHEMA ${name} CASCADE`);await admin.end();throw error;}
  return {pool,config:testConfig(),close:async(poolClosed=false)=>{if(!poolClosed)await pool.end();await admin.query(`DROP SCHEMA ${name} CASCADE`);await admin.end();}};
}
export function message(id:string,number=123) {
  return {id,chatId:"oc_test",messageId:"om_"+id,senderId:"ou_test",content:`请 approve https://github.com/example/project/pull/${number}`,createdAt:new Date().toISOString()};
}
export function fakeGitHub() {
  let writes=0;
  const reviews:Review[]=[];
  const pull:Pull={state:"open",merged:false,draft:false,user:{login:"author"},head:{sha:"sha1"},title:"Fix feature"};
  const github:GitHubPort={login:"reviewer",pull:async()=>structuredClone(pull),reviews:async()=>structuredClone(reviews),approve:async(_ref,sha)=>{
    writes++; const review={id:writes,state:"APPROVED",commit_id:sha,user:{login:"reviewer"}};reviews.push(review);return review;
  }};
  return {github,reviews,pull,writes:()=>writes};
}
