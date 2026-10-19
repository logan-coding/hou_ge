import {test} from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {buildApp} from "../src/api/app.js";
import {storeMessage} from "../src/db/messages.js";
import {processPr} from "../src/agents/pr-approval/process.js";
import {generateReport} from "../src/services/reports/generate.js";
import {fixture,databaseUrl,message,fakeGitHub} from "./fixtures.js";

const opts={skip:!databaseUrl};
const before="2026-02-01T00:00:00+08:00";
const old="2026-01-01T00:00:00Z";
type Fixture=Awaited<ReturnType<typeof fixture>>;
async function source(f:Fixture,id:string,state="merged",status="approved") {
  const event={...message(id),createdAt:old};
  await storeMessage(f.pool,f.config,event);
  await f.pool.query("UPDATE source_messages SET received_at=$2 WHERE id=$1",[id,old]);
  await f.pool.query("UPDATE outbox SET sent_at=$2 WHERE payload->>'eventId'=$1",[id,old]);
  await f.pool.query("INSERT INTO pr_requests(event_id,status,refs,updated_at) VALUES($1,'identified',$2,$3)",
    [id,JSON.stringify([{owner:"example",repo:"project",number:123}]),old]);
  await f.pool.query(`INSERT INTO pr_actions(event_id,owner,repo,pr_number,login,mode,status,pr_state,
    created_at,updated_at,processed_at) VALUES($1,'example','project',123,'reviewer','live',$2,$3,$4,$4,$4)`,
    [id,status,state,old]);
  return event;
}
function setup(f:Fixture) {
  const app=buildApp(f.pool,()=>f.config);
  const headers={authorization:`Bearer ${f.config.runtime.webToken}`};
  const preview=(kinds=["sources"])=>app.inject({method:"POST",url:"/api/data/preview",headers,payload:{before,kinds}});
  const remove=(token:string,confirmation="删除")=>app.inject({
    method:"POST",url:"/api/data/delete",headers,payload:{token,confirmation}
  });
  return {app,headers,preview,remove};
}
test("manual deletion requires auth, valid scope, a signed preview and explicit confirmation",opts,async()=>{
  const f=await fixture();const s=setup(f);
  try {
    for (const path of ["preview","delete"]) {
      assert.equal((await s.app.inject({method:"POST",url:`/api/data/${path}`,payload:{}})).statusCode,401);
    }
    for (const scope of [{before,kinds:[]},{before,kinds:["everything"]},
      {before:"bad",kinds:["sources"]},{before:"2999-01-01T00:00:00Z",kinds:["sources"]}]) {
      assert.equal((await s.app.inject({method:"POST",url:"/api/data/preview",headers:s.headers,payload:scope})).statusCode,400);
    }
    const p=(await s.preview()).json();
    assert.equal((await s.remove(p.token,"")).statusCode,400);
    assert.equal((await s.remove("tampered.preview")).statusCode,409);
    const [raw]=p.token.split(".");
    const payload=JSON.parse(Buffer.from(raw,"base64url").toString());
    payload.expiresAt=Date.now()-1;
    const expired=Buffer.from(JSON.stringify(payload)).toString("base64url");
    const signature=createHmac("sha256",f.config.runtime.webToken).update(expired).digest("base64url");
    assert.equal((await s.remove(`${expired}.${signature}`)).statusCode,409);
  } finally {await s.app.close();await f.close();}
});
test("preview is read only; source deletion removes its history and retains only replay protection",opts,async()=>{
  const f=await fixture();const s=setup(f);const github=fakeGitHub();
  try {
    const event=await source(f,"completed");
    const response=await s.preview();assert.equal(response.statusCode,200,response.body);
    const p=response.json();
    assert.deepEqual(p.counts,{sources:1,sourceGroups:1,requests:1,actions:1,reports:0,notifications:0,outbox:1});
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM source_messages")).rows[0].n,1);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM deleted_pr_sources")).rows[0].n,0);
    const removed=await s.remove(p.token);assert.equal(removed.statusCode,200,removed.body);
    for(const table of ["source_messages","pr_requests","pr_actions","outbox"]) {
      assert.equal((await f.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,0,table);
    }
    const marker=(await f.pool.query("SELECT * FROM deleted_pr_sources")).rows[0];
    assert.equal(marker.source_key.length,64);assert.equal(Object.keys(marker).length,2);
    assert.equal(await storeMessage(f.pool,f.config,event),false);
    assert.equal(await storeMessage(f.pool,f.config,{...event,id:"redelivered-edit",content:event.content+" edited"}),false);
    await processPr(f.pool,f.config,github.github,event.id,true);
    assert.equal(github.writes(),0);
    const report=await generateReport(f.pool,f.config,"daily",false);
    assert.match(report.facts.coverage,/历史来源已手动删除/);
    assert.equal(await storeMessage(f.pool,f.config,message("new-request")),true);
  } finally {await s.app.close();await f.close();}
});
test("active, unresolved, unprocessed and work-item sources remain protected",opts,async()=>{
  const f=await fixture();const s=setup(f);
  try {
    await source(f,"open","open");
    await source(f,"uncertain","merged","uncertain");
    await source(f,"executing","closed","executing");
    await source(f,"unsent");
    await f.pool.query("UPDATE outbox SET sent_at=NULL WHERE payload->>'eventId'='unsent'");
    await source(f,"notice");
    await f.pool.query("INSERT INTO notifications(key,text,status) VALUES('pr:notice:target','check','uncertain')");
    await source(f,"item");
    await f.pool.query("INSERT INTO proposals(event_id,data) VALUES('item','{}')");
    await source(f,"incomplete");
    await f.pool.query("DELETE FROM pr_actions WHERE event_id='incomplete'");
    await source(f,"unclassified");
    await f.pool.query("DELETE FROM pr_requests WHERE event_id='unclassified'");
    await source(f,"ambiguous");
    await f.pool.query("UPDATE pr_requests SET status='ambiguous' WHERE event_id='ambiguous'");
    const p=(await s.preview()).json();
    assert.equal(p.protectedSources,9);assert.equal(p.counts.sources,0);
    assert.equal((await s.remove(p.token)).statusCode,200);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM source_messages")).rows[0].n,9);
  } finally {await s.app.close();await f.close();}
});
test("all revisions are protected together, including a recent edit and a removed-link revision",opts,async()=>{
  const f=await fixture();const s=setup(f);
  try {
    const event=await source(f,"old");
    const edit={...event,id:"revision",content:"link removed",updatedAt:old};
    await storeMessage(f.pool,f.config,edit);
    await f.pool.query("INSERT INTO pr_requests(event_id,status,updated_at) VALUES('revision','ignored',$1)",[old]);
    await f.pool.query("UPDATE outbox SET sent_at=$1 WHERE payload->>'eventId'='revision'",[old]);
    let p=(await s.preview()).json();
    assert.equal(p.protectedSources,1);assert.equal(p.counts.sources,0);
    await f.pool.query("UPDATE source_messages SET received_at=$1 WHERE id='revision'",[old]);
    p=(await s.preview()).json();
    assert.equal(p.counts.sources,2);assert.equal(p.counts.sourceGroups,1);
    assert.equal((await s.remove(p.token)).statusCode,200);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM source_messages")).rows[0].n,0);
  } finally {await s.app.close();await f.close();}
});
test("reports, sent notification content and sent outbox use separate scopes and preserve pending records",opts,async()=>{
  const f=await fixture();const s=setup(f);
  try {
    await f.pool.query(`INSERT INTO reports(kind,start_at,end_at,facts,content,created_at)
      VALUES('daily',$1,'2026-01-02','{}','old report',$1),
        ('weekly',$1,'2026-01-08','{}','pending notice',$1),
        ('monthly',$1,'2026-01-31','{}','recently generated',now())`,[old]);
    const ids=(await f.pool.query("SELECT id FROM reports ORDER BY id")).rows.map(row=>row.id);
    await f.pool.query(`INSERT INTO notifications(key,text,status,error,created_at)
      VALUES('report:'||$2::text,'sent text','sent','old error',$1),
        ('report:'||$3::text,'pending text','pending','',$1),
        ('unknown','uncertain text','uncertain','',$1)`,[old,ids[0],ids[1]]);
    await f.pool.query(`INSERT INTO outbox(job_name,payload,sent_at)
      VALUES('report.generate','{}',$1),('pr.process','{}',NULL),('notify.deliver','{}',now())`,[old]);
    const p=(await s.preview(["reports","notifications","outbox"])).json();
    assert.equal(p.counts.reports,1);assert.equal(p.counts.notifications,1);assert.equal(p.counts.outbox,1);
    assert.equal((await s.remove(p.token)).statusCode,200);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM reports")).rows[0].n,2);
    const notices=(await f.pool.query("SELECT * FROM notifications ORDER BY id")).rows;
    assert.equal(notices[0].text,"");assert.equal(notices[0].error,"");assert.equal(notices[0].status,"sent");
    assert.equal(notices[0].key,`report:${ids[0]}`);
    assert.equal(notices[1].text,"pending text");assert.equal(notices[2].text,"uncertain text");
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM outbox")).rows[0].n,2);
  } finally {await s.app.close();await f.close();}
});
test("cutoff is exclusive and changing eligibility after preview requires another preview",opts,async()=>{
  const f=await fixture();const s=setup(f);
  try {
    await source(f,"changed");
    await source(f,"boundary");
    await f.pool.query("UPDATE source_messages SET received_at=$1 WHERE id='boundary'",[before]);
    const p=(await s.preview()).json();assert.equal(p.counts.sources,1);
    await f.pool.query("UPDATE pr_actions SET status='uncertain' WHERE event_id='changed'");
    const response=await s.remove(p.token);assert.equal(response.statusCode,409,response.body);
    assert.match(response.json().error,/数据已变化/);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM source_messages")).rows[0].n,2);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM deleted_pr_sources")).rows[0].n,0);
  } finally {await s.app.close();await f.close();}
});
test("worker lease blocks deletion and is released after a failed attempt",opts,async()=>{
  const f=await fixture();const s=setup(f);const lease=await f.pool.connect();
  try {
    await source(f,"worker");
    await lease.query("SELECT pg_advisory_lock(410162)");
    const p=(await s.preview()).json();
    const response=await s.remove(p.token);assert.equal(response.statusCode,409);
    assert.match(response.json().error,/停止 worker/);
    await lease.query("SELECT pg_advisory_unlock(410162)");
    assert.equal((await s.remove(p.token)).statusCode,200);
  } finally {await lease.query("SELECT pg_advisory_unlock_all()");lease.release();await s.app.close();await f.close();}
});
test("a delete failure rolls back source receipts and all prior deletions",opts,async()=>{
  const f=await fixture();const s=setup(f);
  try {
    await source(f,"rollback");
    await f.pool.query(`INSERT INTO reports(kind,start_at,end_at,facts,content,created_at)
      VALUES('daily',$1,'2026-01-02','{}','report',$1)`,[old]);
    await f.pool.query(`CREATE FUNCTION reject_report_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated delete failure'; END $$`);
    await f.pool.query("CREATE TRIGGER fail_delete BEFORE DELETE ON reports FOR EACH ROW EXECUTE FUNCTION reject_report_delete()");
    const p=(await s.preview(["sources","reports"])).json();
    assert.equal((await s.remove(p.token)).statusCode,500);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM source_messages")).rows[0].n,1);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM pr_actions")).rows[0].n,1);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM outbox")).rows[0].n,1);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM deleted_pr_sources")).rows[0].n,0);
  } finally {await s.app.close();await f.close();}
});
test("manual deletion is bounded and an old preview cannot delete the next batch",opts,async()=>{
  const f=await fixture();const s=setup(f);
  try {
    await f.pool.query(`INSERT INTO outbox(job_name,payload,sent_at)
      SELECT 'report.generate','{}'::jsonb,$1 FROM generate_series(1,501)`,[old]);
    const p=(await s.preview(["outbox"])).json();
    assert.equal(p.counts.outbox,500);assert.equal(p.batchLimit,500);
    assert.equal((await s.remove(p.token)).statusCode,200);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM outbox")).rows[0].n,1);
    assert.equal((await s.remove(p.token)).statusCode,409);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM outbox")).rows[0].n,1);
    const remaining=(await s.preview(["outbox"])).json();
    assert.equal(remaining.counts.outbox,1);
  } finally {await s.app.close();await f.close();}
});
