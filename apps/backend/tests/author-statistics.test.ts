import {test} from "node:test";
import assert from "node:assert/strict";
import type {Pool} from "pg";
import {buildApp} from "../src/api/app.js";
import {pullAuthor} from "../src/integrations/github/client.js";
import {authorPeriod,authorStatistics,backfillAuthors} from "../src/services/reports/author-statistics.js";
import {databaseUrl,fakeGitHub,fixture,message,testConfig} from "./fixtures.js";
import {storeMessage} from "../src/db/messages.js";
import {processPr} from "../src/agents/pr-approval/process.js";

test("author periods use Shanghai midnight and Monday boundaries",()=>{
  assert.deepEqual(authorPeriod("daily","2026-10-30"),{
    start:"2026-10-29T16:00:00.000Z",end:"2026-10-30T16:00:00.000Z",from:"2026-10-30",to:"2026-10-30"
  });
  assert.deepEqual(authorPeriod("weekly","2026-10-30"),{
    start:"2026-10-25T16:00:00.000Z",end:"2026-11-01T16:00:00.000Z",from:"2026-10-26",to:"2026-11-01"
  });
});

test("author metadata requires a stable id and restricts avatar hosts",()=>{
  const pull={state:"open",merged:false,draft:false,title:"test",head:{sha:"a"},user:{id:7,login:"alice",avatar_url:"https://avatars.githubusercontent.com/u/7?v=4"}};
  assert.deepEqual(pullAuthor(pull),{id:"7",login:"alice",avatar:pull.user.avatar_url});
  assert.equal(pullAuthor({...pull,user:{login:"alice"}}),null);
  assert.equal(pullAuthor({...pull,user:{...pull.user,avatar_url:"https://other.example/avatar"}})?.avatar,null);
});

test("history backfill is bounded and stops on provider failure",async()=>{
  const updates:unknown[][]=[];
  const pool={query:async(sql:string,values:unknown[])=>{
    if(sql.startsWith("SELECT"))return {rows:Array.from({length:6},(_,i)=>({owner:"example",repo:"project",number:i+1}))};
    updates.push(values);return {rows:[]};
  }} as unknown as Pool;
  let calls=0;
  const result=await backfillAuthors(pool,testConfig(),{pull:async()=>{
    calls++;if(calls===2)throw new Error("GitHub HTTP 429 GET /pulls");
    return {state:"open",merged:false,draft:false,title:"",head:{sha:"a"},user:{id:7,login:"alice"}};
  }});
  assert.equal(calls,2);assert.equal(updates.length,1);
  assert.deepEqual(result,{updated:1,unavailable:0,stopped:true,done:false,cursor:{owner:"example",repo:"project",number:1}});
});

test("statistics deduplicate PRs and record filters include all matching sources",{skip:!databaseUrl},async()=>{
  const f=await fixture();const app=buildApp(f.pool,()=>f.config);
  const headers={authorization:`Bearer ${f.config.runtime.webToken}`};
  try {
    for(const id of ["one","two","unknown","outside"]) {
      await storeMessage(f.pool,f.config,message(id));
      await f.pool.query("UPDATE source_messages SET received_at=$2 WHERE id=$1",
        [id,id==="outside"?"2026-10-30T16:00:00Z":"2026-10-29T16:00:00Z"]);
    }
    const refs=(...numbers:number[])=>JSON.stringify(numbers.map(number=>({owner:"example",repo:"project",number})));
    for(const [id,values] of [["one",refs(123,124)],["two",refs(123)],["unknown",refs(125)],["outside",refs(126)]]) {
      await f.pool.query("INSERT INTO pr_requests(event_id,status,refs) VALUES($1,'identified',$2)",[id,values]);
    }
    await f.pool.query(`INSERT INTO pr_actions(event_id,owner,repo,pr_number,login,mode,status,author_id,author_login)
      VALUES ('one','example','project',123,'reviewer','live','approved','7','alice'),
             ('one','example','project',124,'reviewer','live','skipped','7','alice'),
             ('two','example','project',123,'reviewer','live','already-approved',NULL,NULL)`);
    const stats=await authorStatistics(f.pool,"daily","2026-10-30");
    assert.equal(stats.total,3);
    assert.deepEqual(stats.authors.map((a:{author_id:string|null;count:number})=>[a.author_id,a.count]),[["7",2],[null,1]]);
    const selected=await app.inject({url:"/api/pr-activity?author=7&from=2026-10-30&to=2026-10-30",headers});
    assert.equal(selected.statusCode,200,selected.body);assert.equal(selected.json().total,2);
    const older=selected.json().items.find((item:{id:string})=>item.id==="two");
    assert.equal(older.actions[0].author_login,"alice");
    const unknown=await app.inject({url:"/api/pr-activity?author=unknown&from=2026-10-30&to=2026-10-30",headers});
    assert.equal(unknown.statusCode,200,unknown.body);assert.equal(unknown.json().total,1);
    assert.equal(unknown.json().items[0].id,"unknown");
    const unauthorized=await app.inject({url:"/api/pr-author-statistics?kind=daily&date=2026-10-30"});
    assert.equal(unauthorized.statusCode,401);
  } finally {await app.close();await f.close();}
});

test("history backfill advances across bounded batches and retains unavailable authors",{skip:!databaseUrl},async()=>{
  const f=await fixture();
  try {
    for(let i=1;i<=7;i++){
      await storeMessage(f.pool,f.config,message(`backfill-${i}`));
      await f.pool.query(`INSERT INTO pr_actions(event_id,owner,repo,pr_number,login,mode,status)
        VALUES($1,'example','project',$2,'reviewer','live','skipped')`,[`backfill-${i}`,i]);
    }
    const github={pull:async(ref:{number:number})=>{
      if(ref.number===3)throw new Error("GitHub HTTP 404 GET /pulls");
      return {state:"open",merged:false,draft:false,title:"",head:{sha:"a"},user:{id:ref.number,login:`user${ref.number}`}};
    }};
    const first=await backfillAuthors(f.pool,f.config,github);
    assert.equal(first.updated,4);assert.equal(first.unavailable,1);assert.equal(first.done,false);
    assert.equal(first.cursor?.number,5);
    const second=await backfillAuthors(f.pool,f.config,github,first.cursor!);
    assert.equal(second.updated,2);assert.equal(second.done,true);
    const rows=(await f.pool.query("SELECT pr_number,author_id FROM pr_actions ORDER BY pr_number")).rows;
    assert.deepEqual(rows.map((row:{author_id:string|null})=>row.author_id),["1","2",null,"4","5","6","7"]);
  } finally {await f.close();}
});

test("PR processing records author metadata without changing dry-run behavior",{skip:!databaseUrl},async()=>{
  const f=await fixture();const github=fakeGitHub();
  try {
    github.pull.user.id=42;github.pull.user.login="author";
    github.pull.user.avatar_url="https://avatars.githubusercontent.com/u/42";
    await storeMessage(f.pool,f.config,message("author-source"));
    await processPr(f.pool,f.config,github.github,"author-source",false);
    const {rows}=await f.pool.query("SELECT author_id,author_login,author_avatar_url,status FROM pr_actions");
    assert.deepEqual(rows[0],{author_id:"42",author_login:"author",author_avatar_url:"https://avatars.githubusercontent.com/u/42",status:"dry-run"});
    assert.equal(github.writes(),0);
  } finally {await f.close();}
});
