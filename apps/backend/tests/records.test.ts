import {test} from "node:test";
import assert from "node:assert/strict";
import type {Pool} from "pg";
import {buildApp} from "../src/api/app.js";
import {databaseUrl,fixture,message,testConfig} from "./fixtures.js";
import {storeMessage} from "../src/db/messages.js";

test("record search validates input and parameterizes filters and pagination",async()=>{
  const calls:{sql:string;values:unknown[]}[]=[];
  const pool={query:async(sql:string,values:unknown[]=[])=>{
    calls.push({sql,values});
    return {rows:sql.includes("count(*)")?[{total:2}]:[{id:"1"}]};
  }} as unknown as Pool;
  const config=testConfig();
  const app=buildApp(pool,()=>config);
  const headers={authorization:`Bearer ${config.runtime.webToken}`};
  try {
    assert.equal((await app.inject({url:"/api/records"})).statusCode,401);
    for(const query of ["page=0","limit=101","status=unknown","from=2026-03-02&to=2026-03-01","from=invalid"]) {
      assert.equal((await app.inject({url:`/api/records?${query}`,headers})).statusCode,400,query);
    }
    const response=await app.inject({url:"/api/records?q=repo%25&status=failed&from=2026-01-01&to=2026-01-31&page=2&limit=1",headers});
    assert.equal(response.statusCode,200,response.body);
    assert.deepEqual(response.json(),{items:[{id:"1"}],total:2,page:2,limit:1,agentId:"pr-approval"});
    assert.equal(calls.length,2);
    assert.deepEqual(calls[0].values,["failed","%repo\\%%","2026-01-01","2026-01-31"]);
    assert.deepEqual(calls[1].values,["failed","%repo\\%%","2026-01-01","2026-01-31",1,1]);
    assert.match(calls[0].sql,/Asia\/Shanghai/);
    assert.doesNotMatch(calls[0].sql,/repo%/);
  } finally {await app.close();}
});

test("source records require authentication and use bounded pagination",async()=>{
  const calls:{sql:string;values:unknown[]}[]=[];
  const pool={query:async(sql:string,values:unknown[]=[])=>{
    calls.push({sql,values});
    return {rows:sql.includes("count(*)")?[{total:26}]:[{id:"source-1"}]};
  }} as unknown as Pool;
  const config=testConfig();
  const app=buildApp(pool,()=>config);
  const headers={authorization:`Bearer ${config.runtime.webToken}`};
  try {
    assert.equal((await app.inject({url:"/api/source-records"})).statusCode,401);
    for(const query of ["page=0","limit=101","page=foo"]) {
      assert.equal((await app.inject({url:`/api/source-records?${query}`,headers})).statusCode,400);
    }
    const response=await app.inject({url:"/api/source-records?page=2&limit=25",headers});
    assert.equal(response.statusCode,200,response.body);
    assert.deepEqual(response.json(),{items:[{id:"source-1"}],total:26,page:2,limit:25});
    assert.deepEqual(calls[1].values,[25,25]);
    assert.match(calls[1].sql,/ORDER BY m\.received_at DESC,m\.id DESC/);
  } finally {await app.close();}
});

test("unified activity validates filters and pages sources before collecting all actions",async()=>{
  const calls:{sql:string;values:unknown[]}[]=[];
  const pool={query:async(sql:string,values:unknown[]=[])=>{
    calls.push({sql,values});
    return {rows:sql.includes("count(*)")?[{total:1}]:[{id:"source",actions:[]}]};
  }} as unknown as Pool;
  const config=testConfig();const app=buildApp(pool,()=>config);
  const headers={authorization:`Bearer ${config.runtime.webToken}`};
  try {
    assert.equal((await app.inject({url:"/api/pr-activity"})).statusCode,401);
    for(const q of ["status=invalid","page=0","from=2026-10-02&to=2026-10-01"]) {
      assert.equal((await app.inject({url:`/api/pr-activity?${q}`,headers})).statusCode,400);
    }
    const res=await app.inject({url:"/api/pr-activity?status=failed&q=repo%25&page=2&limit=1",headers});
    assert.equal(res.statusCode,200,res.body);
    assert.deepEqual(calls[0].values,["failed","%repo\\%%"]);
    assert.deepEqual(calls[1].values,["failed","%repo\\%%",1,1]);
    assert.match(calls[1].sql,/WHERE a\.event_id=m\.id\),'[\[\]]+'::json/);
    assert.equal(res.json().items[0].id,"source");
  } finally {await app.close();}
});

test("unified activity retains sources without actions and all actions of a filtered source",{skip:!databaseUrl},async()=>{
  const f=await fixture();const app=buildApp(f.pool,()=>f.config);
  const headers={authorization:`Bearer ${f.config.runtime.webToken}`};
  try {
    for(const id of ["multi","empty"]) await storeMessage(f.pool,f.config,message(id));
    await f.pool.query(`INSERT INTO pr_actions(event_id,owner,repo,pr_number,login,mode,status)
      VALUES ('multi','example','project',123,'reviewer','live','failed'),
             ('multi','example','project',124,'reviewer','live','approved')`);
    const all=(await app.inject({url:"/api/pr-activity?limit=1",headers})).json();
    assert.equal(all.total,2);assert.equal(all.items.length,1);
    const failed=(await app.inject({url:"/api/pr-activity?status=failed",headers})).json();
    assert.equal(failed.total,1);assert.equal(failed.items[0].actions.length,2);
    const empty=(await app.inject({url:"/api/pr-activity?status=no-action",headers})).json();
    assert.equal(empty.total,1);assert.equal(empty.items[0].id,"empty");assert.deepEqual(empty.items[0].actions,[]);
  } finally {await app.close();await f.close();}
});
