import {test} from "node:test";
import assert from "node:assert/strict";
import {fixture,databaseUrl,message,fakeGitHub} from "./fixtures.js";
import {storeMessage,sourceLockKey,isCurrentMessage} from "../src/db/messages.js";
import {normalizeMessage} from "../src/integrations/feishu/normalize.js";
import {processPr} from "../src/agents/pr-approval/process.js";
import {changeControl} from "../src/services/actions/controls.js";
import {resolveAction} from "../src/services/actions/resolve.js";
import {buildApp} from "../src/api/app.js";
import {generateReport} from "../src/services/reports/generate.js";
const opts={skip:!databaseUrl};
test("exact revisions support link removal and restoration without duplicates or stale replay",opts,async()=>{
 const f=await fixture();
 try{
  const raw={chat_id:"oc_test",message_id:"om_restore",create_time:"1792405135053",
   update_time:"1792405135053",content:"https://github.com/example/project/pull/123",__houGeMetadataVersion:1};
  const original=normalizeMessage(raw);
  const removed=normalizeMessage({...raw,content:"",update_time:"1792405195053"});
  const restored=normalizeMessage({...raw,update_time:"1792405255053"});
  assert.equal(await storeMessage(f.pool,f.config,original),true);
  assert.equal(await storeMessage(f.pool,f.config,removed),true);
  assert.equal(await storeMessage(f.pool,f.config,restored),true);
  assert.equal(await storeMessage(f.pool,f.config,restored),false);
  assert.equal(await storeMessage(f.pool,f.config,removed),false);
  assert.equal(await isCurrentMessage(f.pool,restored.id),true);
  assert.equal(await isCurrentMessage(f.pool,original.id),false);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM outbox")).rows[0].n,3);
 }finally{await f.close();}
});
test("upgrading legacy search metadata preserves action identity and does not queue a fresh approval",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();
 try{
  const legacy=normalizeMessage({chat_id:"oc_test",message_id:"om_legacy",create_time:"2026-10-19 18:18",
   content:"https://github.com/example/project/pull/123"});
  await storeMessage(f.pool,f.config,legacy);await processPr(f.pool,f.config,g.github,legacy.id,true);
  const precise=normalizeMessage({chat_id:"oc_test",message_id:"om_legacy",create_time:"1792405135053",
   update_time:"1792405135053",body:{content:JSON.stringify({text:legacy.content})},__houGeMetadataVersion:1});
  assert.equal(await storeMessage(f.pool,f.config,precise),false);
  assert.equal(await storeMessage(f.pool,f.config,precise),false);
  const rows=(await f.pool.query("SELECT * FROM source_messages")).rows;
  assert.equal(rows.length,1);assert.equal(rows[0].id,legacy.id);
  assert.equal(rows[0].created_at.toISOString(),precise.createdAt);assert.equal(rows[0].metadata_version,1);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM outbox")).rows[0].n,1);
  g.reviews[0].state="DISMISSED";
  assert.equal(await storeMessage(f.pool,f.config,precise),false);assert.equal(g.writes(),1);
 }finally{await f.close();}
});
for(const completed of ["approved","already-approved"] as const)
test(`legacy full-text metadata upgrades preserve ${completed} after dismissal and a new head`,opts,async()=>{
 const f=await fixture(),g=fakeGitHub();
 try{
  const legacy=normalizeMessage({chat_id:"oc_test",message_id:"om_legacy_fulltext",create_time:"2026-10-19 18:18",
   content:"请 approve https://github.com/example/project/pull/123/files，重复链接 https://github.com/example/project/pull/123"});
  await storeMessage(f.pool,f.config,legacy);
  // Releases before link-only storage kept the surrounding text. Upgrades leave it intact.
  await f.pool.query("UPDATE source_messages SET content=$2 WHERE id=$1",[legacy.id,legacy.content]);
  if(completed==="already-approved")g.reviews.push({id:100,state:"APPROVED",commit_id:"sha1",user:{login:"reviewer"}});
  await processPr(f.pool,f.config,g.github,legacy.id,true);
  const originalAction=(await f.pool.query("SELECT * FROM pr_actions")).rows[0];
  assert.equal(originalAction.status,completed);
  const writes=g.writes();
  g.reviews[0].state="DISMISSED";g.pull.head.sha="sha2";
  const precise=normalizeMessage({chat_id:"oc_test",message_id:"om_legacy_fulltext",
   create_time:"1792405135053",update_time:"1792405135053",
   body:{content:JSON.stringify({text:legacy.content})},__houGeMetadataVersion:1});
  assert.equal(await storeMessage(f.pool,f.config,precise),false,"Metadata upgrades must not create a new source request");
  assert.equal(await storeMessage(f.pool,f.config,precise),false);
  const sources=(await f.pool.query("SELECT * FROM source_messages")).rows;
  assert.equal(sources.length,1);assert.equal(sources[0].id,legacy.id);
  assert.equal(sources[0].content,legacy.content);
  assert.equal(sources[0].metadata_version,1);
  assert.equal(sources[0].created_at.toISOString(),precise.createdAt);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM outbox")).rows[0].n,1);
  await processPr(f.pool,f.config,g.github,legacy.id,true);
  assert.equal(g.writes(),writes,"An unchanged historical message must not approve a new head");
  const preserved=(await f.pool.query("SELECT * FROM pr_actions WHERE id=$1",[originalAction.id])).rows[0];
  assert.equal(preserved.status,completed);assert.equal(preserved.review_id,originalAction.review_id);
  assert.equal(preserved.processed_at.toISOString(),originalAction.processed_at.toISOString());
 }finally{await f.close();}
});
test("legacy full-text upgrades retain genuine PR target changes",opts,async()=>{
 const f=await fixture();
 try{
  const legacy=normalizeMessage({chat_id:"oc_test",message_id:"om_legacy_changed",create_time:"2026-10-19 18:18",
   content:"请 approve https://github.com/example/project/pull/123"});
  await storeMessage(f.pool,f.config,legacy);
  await f.pool.query("UPDATE source_messages SET content=$2 WHERE id=$1",[legacy.id,legacy.content]);
  const precise=normalizeMessage({chat_id:"oc_test",message_id:"om_legacy_changed",
   create_time:"1792405135053",update_time:"1792405195053",
   content:"请 approve https://github.com/example/project/pull/124",__houGeMetadataVersion:1});
  assert.equal(await storeMessage(f.pool,f.config,precise),true);
  assert.equal(await isCurrentMessage(f.pool,precise.id),true);
  assert.equal((await f.pool.query("SELECT content FROM source_messages WHERE id=$1",[precise.id])).rows[0].content,
   "https://github.com/example/project/pull/124");
 }finally{await f.close();}
});
test("a genuine edit after the last legacy observation is retained as a new precise revision",opts,async()=>{
 const f=await fixture();
 try{
  const legacy=normalizeMessage({chat_id:"oc_test",message_id:"om_new_edit",create_time:"2026-10-19 18:18",
   content:"https://github.com/example/project/pull/123"});
  await storeMessage(f.pool,f.config,legacy);
  await f.pool.query("UPDATE source_messages SET received_at='2026-10-19T10:19:00Z' WHERE id=$1",[legacy.id]);
  const precise=normalizeMessage({chat_id:"oc_test",message_id:"om_new_edit",create_time:"1792405135053",
   update_time:"1792405255053",content:legacy.content,__houGeMetadataVersion:1});
  assert.equal(await storeMessage(f.pool,f.config,precise),true);
  assert.equal(await isCurrentMessage(f.pool,precise.id),true);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM source_messages")).rows[0].n,2);
 }finally{await f.close();}
});
test("a completed already-approved request remains completed after dismissal and a new head",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();
 try{
  g.reviews.push({id:100,state:"APPROVED",commit_id:"sha1",user:{login:"reviewer"}});
  await storeMessage(f.pool,f.config,message("completed"));
  await processPr(f.pool,f.config,g.github,"completed",true);
  assert.equal((await f.pool.query("SELECT status FROM pr_actions")).rows[0].status,"already-approved");
  g.reviews[0].state="DISMISSED";
  await processPr(f.pool,f.config,g.github,"completed",true);
  await processPr(f.pool,f.config,g.github,"completed",true);
  assert.equal(g.writes(),0);
  assert.equal((await f.pool.query("SELECT status FROM pr_actions")).rows[0].status,"already-approved");
  g.pull.head.sha="sha2";
  await processPr(f.pool,f.config,g.github,"completed",true);assert.equal(g.writes(),0);
  await storeMessage(f.pool,f.config,message("fresh"));
  await processPr(f.pool,f.config,g.github,"fresh",true);assert.equal(g.writes(),1);
 }finally{await f.close();}
});
test("a source edit committed during remote eligibility checks prevents approval",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();const pull=g.github.pull;let reads=0;
 try{
  const original=message("edit-during-read");await storeMessage(f.pool,f.config,original);
  g.github.pull=async ref=>{
   if(++reads===2)await storeMessage(f.pool,f.config,{
    ...original,id:"removed",content:"",updatedAt:new Date(Date.now()+1000).toISOString()
   });
   return pull(ref);
  };
  await processPr(f.pool,f.config,g.github,original.id,true);
  assert.equal(g.writes(),0);
  assert.equal((await f.pool.query("SELECT reason FROM pr_actions")).rows[0].reason,"source-superseded");
 }finally{await f.close();}
});
test("an edit arriving after the final source check waits until the approval result is persisted",{...opts,timeout:15000},async()=>{
 const f=await fixture();const g=fakeGitHub();const approve=g.github.approve;
 let release!:()=>void,started!:()=>void;
 const gate=new Promise<void>(r=>{release=r;});const writing=new Promise<void>(r=>{started=r;});
 let processing:Promise<void>|undefined,editing:Promise<boolean>|undefined;
 try{
  const original=message("edit-during-write");await storeMessage(f.pool,f.config,original);
  g.github.approve=async(ref,sha)=>{started();await gate;return approve(ref,sha);};
  processing=processPr(f.pool,f.config,g.github,original.id,true);await writing;
  const key=sourceLockKey(original.chatId,original.messageId);
  const probe=await f.pool.connect();
  try{
   const lock=(await probe.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired",[key])).rows[0].acquired;
   assert.equal(lock,false,"The source update lock must be held while approval is in flight");
  }finally{probe.release();}
  let edited=false;
  editing=storeMessage(f.pool,f.config,{...original,id:"edit-after-check",content:"",
   updatedAt:new Date(Date.now()+1000).toISOString()}).then(result=>{edited=true;return result;});
  await new Promise(r=>setImmediate(r));assert.equal(edited,false);
  release();await processing;assert.equal(await editing,true);assert.equal(g.writes(),1);
  assert.equal((await f.pool.query("SELECT status FROM pr_actions")).rows[0].status,"approved");
 }finally{release?.();await Promise.allSettled([processing,editing]);await f.close();}
});
test("ordinary chat and invalid PR targets are neither stored nor queued",opts,async()=>{
 const f=await fixture();
 try{
  for(const [index,content] of [
   "大家早上好", "请 approve 上面那个", "https://github.com/example/project",
   "https://github.com/example/project/issues/123", "https://github.com/example/project/pull/0"
  ].entries()){
   assert.equal(await storeMessage(f.pool,f.config,{...message(`ordinary-${index}`),content}),false);
  }
  for(const table of ["source_messages","outbox","pr_requests"]){
   assert.equal((await f.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,0,table);
  }
 }finally{await f.close();}
});
test("PR sources retain only canonical links and metadata, with duplicate delivery deduplicated",opts,async()=>{
 const f=await fixture();
 try{
  const event={...message("links-only"),content:"私人聊天正文 https://github.com/Example/Project/pull/123/changes "+
   "https://github.com/example/project/pull/123 https://github.com/Other/Repo/pull/456?tab=files 结束聊天"};
  assert.equal(await storeMessage(f.pool,f.config,event),true);
  assert.equal(await storeMessage(f.pool,f.config,event),false);
  const stored=(await f.pool.query("SELECT * FROM source_messages")).rows;
  assert.equal(stored.length,1);assert.equal(stored[0].id,event.id);
  assert.equal(stored[0].chat_id,event.chatId);assert.equal(stored[0].message_id,event.messageId);
  assert.equal(stored[0].content,"https://github.com/example/project/pull/123\nhttps://github.com/other/repo/pull/456");
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM outbox")).rows[0].n,1);
 }finally{await f.close();}
});
test("parallel duplicate sources and requests submit one approval; source/outbox is atomic",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();
 try{
  const event=message("one");await Promise.all([storeMessage(f.pool,f.config,event),storeMessage(f.pool,f.config,event)]);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM source_messages")).rows[0].n,1);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM outbox")).rows[0].n,1);
  await storeMessage(f.pool,f.config,message("two"));
  await Promise.all([processPr(f.pool,f.config,g.github,"one",true),processPr(f.pool,f.config,g.github,"two",true)]);
  assert.equal(g.writes(),1);
  assert.deepEqual((await f.pool.query("SELECT status FROM pr_actions ORDER BY id")).rows.map(r=>r.status),["approved","already-approved"]);
 }finally{await f.close();}
});
test("lost write response is verified remotely and crash intent is reconciled",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();const approve=g.github.approve;
 try{
  g.github.approve=async(ref,sha)=>{await approve(ref,sha);throw new Error("lost response");};
  await storeMessage(f.pool,f.config,message("one"));await processPr(f.pool,f.config,g.github,"one",true);
  assert.equal(g.writes(),1);assert.equal((await f.pool.query("SELECT status FROM pr_actions")).rows[0].status,"approved");
  await f.pool.query("UPDATE pr_actions SET status='executing',review_id=NULL");
  await storeMessage(f.pool,f.config,message("two"));await processPr(f.pool,f.config,g.github,"two",true);
  assert.equal((await f.pool.query("SELECT status FROM pr_actions WHERE event_id='one'")).rows[0].status,"approved");assert.equal(g.writes(),1);
 }finally{await f.close();}
});
test("unknown writes and failed verification block retries across messages and restarts",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();let writes=0;let reads=0;
 try{
  g.github.approve=async()=>{writes++;throw new Error("timeout");};
  g.github.reviews=async()=>{if(++reads>1)throw new Error("read unavailable");return [];};
  await storeMessage(f.pool,f.config,message("one"));await processPr(f.pool,f.config,g.github,"one",true);
  assert.equal((await f.pool.query("SELECT status FROM pr_actions")).rows[0].status,"uncertain");
  g.github.reviews=async()=>[];
  await storeMessage(f.pool,f.config,message("two"));await processPr(f.pool,f.config,g.github,"two",true);
  await processPr(f.pool,f.config,g.github,"one",true);assert.equal(writes,1);
  const id=(await f.pool.query("SELECT id FROM pr_actions WHERE event_id='one'")).rows[0].id;
  assert.equal(await resolveAction(f.pool,g.github,Number(id)),"uncertain");
  assert.equal(await resolveAction(f.pool,g.github,Number(id),true),"failed");
  await processPr(f.pool,f.config,g.github,"one",true);assert.equal(writes,2);
 }finally{await f.close();}
});
test("pause, exclusions, scope removal, own and closed PRs never write",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();
 try{
  await storeMessage(f.pool,f.config,message("one"));
  await changeControl(f.pool,async c=>{await c.query("UPDATE assistant_controls SET paused=true");});
  await processPr(f.pool,f.config,g.github,"one",true);
  assert.equal((await f.pool.query("SELECT reason FROM pr_actions")).rows[0].reason,"paused");
  await changeControl(f.pool,async c=>{await c.query("UPDATE assistant_controls SET paused=false");await c.query("INSERT INTO excluded_prs VALUES('example','project',123,now())");});
  await processPr(f.pool,f.config,g.github,"one",true);
  assert.equal((await f.pool.query("SELECT reason FROM pr_actions")).rows[0].reason,"excluded");
  await f.pool.query("DELETE FROM excluded_prs");
  let calls=0;
  await processPr(f.pool,f.config,g.github,"one",true,()=>{const c=structuredClone(f.config);if(++calls>=3)c.github.repositories=["other/repo"];return c;});
  assert.equal((await f.pool.query("SELECT reason FROM pr_actions ORDER BY id DESC")).rows[0].reason,"scope-changed");
  for(const state of ["closed","draft","self"]){
    g.pull.state=state==="closed"?"closed":"open";g.pull.draft=state==="draft";g.pull.user.login=state==="self"?"reviewer":"author";
    await processPr(f.pool,f.config,g.github,"one",true);
  }
  assert.equal(g.writes(),0);
 }finally{await f.close();}
});
test("new commits and dismissed approvals require fresh requests; changed head at write is skipped",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();
 try{
  await storeMessage(f.pool,f.config,message("one"));await processPr(f.pool,f.config,g.github,"one",true);
  g.reviews[0].state="DISMISSED";
  await processPr(f.pool,f.config,g.github,"one",true);assert.equal(g.writes(),1);
  await storeMessage(f.pool,f.config,message("two"));await processPr(f.pool,f.config,g.github,"two",true);assert.equal(g.writes(),2);
  g.pull.head.sha="sha2";await processPr(f.pool,f.config,g.github,"one",true);assert.equal(g.writes(),2);
  await storeMessage(f.pool,f.config,message("three"));
  const pull=g.github.pull;let calls=0;g.github.pull=async(ref)=>{const p=await pull(ref);p.head.sha=`changing-${++calls}`;return p;};
  await processPr(f.pool,f.config,g.github,"three",true);assert.equal(g.writes(),2);
  assert.match((await f.pool.query("SELECT reason FROM pr_actions WHERE event_id='three'")).rows[0].reason,/version-changed/);
 }finally{await f.close();}
});
test("multiple PRs isolate permission failures and keep source, identity, title and state",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();const original=g.github.pull;
 try{
  const event=message("one");event.content+=" https://github.com/example/project/pull/124";
  g.github.pull=async(ref)=>{if(ref.number===123)throw new Error("GitHub HTTP 403");return original(ref);};
  await storeMessage(f.pool,f.config,event);await processPr(f.pool,f.config,g.github,"one",true);
  const rows=(await f.pool.query("SELECT * FROM pr_actions ORDER BY pr_number")).rows;
  assert.equal(rows[0].status,"failed");assert.equal(rows[1].status,"approved");assert.equal(rows[1].title,"Fix feature");assert.equal(rows[1].pr_state,"open");
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM notifications")).rows[0].n,1);
 }finally{await f.close();}
});
test("retry after an unknown-head read failure repairs the original row instead of leaving it failed",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();const pull=g.github.pull;
 try{
  const event=message("unknown-head-retry");
  await storeMessage(f.pool,f.config,event);
  g.github.pull=async()=>{throw new Error("GitHub HTTP 404");};
  await processPr(f.pool,f.config,g.github,event.id,true);
  const failed=(await f.pool.query("SELECT * FROM pr_actions")).rows[0];
  assert.equal(failed.status,"failed");
  assert.equal(failed.head_sha,"");

  g.github.pull=pull;
  g.pull.state="closed";g.pull.merged=true;
  await processPr(f.pool,f.config,g.github,event.id,true);

  const repaired=(await f.pool.query("SELECT * FROM pr_actions")).rows;
  assert.equal(repaired.length,1);
  assert.equal(repaired[0].id,failed.id);
  assert.equal(repaired[0].status,"skipped");
  assert.equal(repaired[0].reason,"merged");
  assert.equal(repaired[0].head_sha,"sha1");
  assert.equal(repaired[0].pr_state,"merged");
  assert.equal(g.writes(),0);
 }finally{await f.close();}
});
test("retry removes an unknown-head failure artifact when the verified version already exists",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();
 try{
  const event=message("duplicate-unknown-head-retry");
  await storeMessage(f.pool,f.config,event);
  g.pull.state="closed";g.pull.merged=true;
  await processPr(f.pool,f.config,g.github,event.id,true);
  const verified=(await f.pool.query("SELECT * FROM pr_actions")).rows[0];
  assert.equal(verified.status,"skipped");
  assert.equal(verified.reason,"merged");

  await f.pool.query(`INSERT INTO pr_actions
    (event_id,owner,repo,pr_number,head_sha,login,mode,status,reason,pr_state)
    VALUES($1,'example','project',123,'','reviewer','live','failed','GitHub HTTP 404','')`,
    [event.id]);
  await processPr(f.pool,f.config,g.github,event.id,true);

  const rows=(await f.pool.query("SELECT * FROM pr_actions")).rows;
  assert.equal(rows.length,1);
  assert.equal(rows[0].id,verified.id);
  assert.equal(rows[0].status,"skipped");
  assert.equal(rows[0].reason,"merged");
  assert.equal(rows[0].head_sha,"sha1");
  assert.equal(g.writes(),0);
 }finally{await f.close();}
});
test("API auth, pause, exclusions, request retry and report enqueue persist correctly",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();const app=buildApp(f.pool,()=>f.config);
 const headers={authorization:`Bearer ${f.config.runtime.webToken}`};
 try{
  assert.equal((await app.inject({url:"/api/actions"})).statusCode,401);
  assert.equal((await app.inject({url:"/api/health"})).statusCode,200);
  assert.equal((await app.inject({url:"/api/health?bypass=1"})).statusCode,200);
  assert.equal((await app.inject({url:"/api/settings",headers})).json().repositoryMode,"any");
  assert.equal((await app.inject({method:"POST",url:"/api/controls",headers,payload:{paused:true}})).statusCode,200);
  await storeMessage(f.pool,f.config,message("one"));await processPr(f.pool,f.config,g.github,"one",true);
  const action=(await app.inject({url:"/api/actions",headers})).json()[0];
  assert.equal(action.source_content,"https://github.com/example/project/pull/123");
  assert.equal((await app.inject({method:"POST",url:`/api/actions/${action.id}/retry`,headers,payload:{}})).statusCode,200);
  await f.pool.query("UPDATE pr_actions SET status='uncertain'");
  assert.equal((await app.inject({method:"POST",url:`/api/actions/${action.id}/retry`,headers,payload:{}})).statusCode,409);
  assert.equal((await app.inject({method:"POST",url:"/api/reports",headers,payload:{kind:"weekly",previous:true}})).statusCode,200);
  assert.equal((await app.inject({method:"POST",url:"/api/reports",headers,payload:{kind:"invalid"}})).statusCode,400);
  assert.equal((await app.inject({method:"POST",url:"/api/exclusions",headers,payload:{owner:"Example",repo:"Project",number:123,excluded:true}})).statusCode,200);
  assert.equal((await f.pool.query("SELECT owner FROM excluded_prs")).rows[0].owner,"example");
 }finally{await app.close();await f.close();}
});
test("daily weekly monthly reports count requests, unique PRs and approvals separately",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();
 try{
  await storeMessage(f.pool,f.config,message("one"));await storeMessage(f.pool,f.config,message("two"));
  await processPr(f.pool,f.config,g.github,"one",false);await processPr(f.pool,f.config,g.github,"one",true);await processPr(f.pool,f.config,g.github,"two",true);
  for (const kind of ["daily","weekly","monthly"] as const){
    const report=await generateReport(f.pool,f.config,kind,false);
    assert.equal(report.facts.requestMessages,2);assert.equal(report.facts.uniquePrs,1);assert.equal(report.facts.approvedActions,1);assert.equal(report.facts.dryRunActions,1);
    assert.equal(report.facts.alreadyApproved,1);assert.match(report.content,/不代表代码审查/);
  }
 }finally{await f.close();}
});
test("an edited or retracted source cannot execute its old queued request",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();
 try{
  const original=message("one");await storeMessage(f.pool,f.config,original);
  const retracted={...original,id:"edited",content:"不要 approve",updatedAt:new Date(Date.now()+1000).toISOString()};
  assert.equal(await storeMessage(f.pool,f.config,retracted),true);
  assert.equal((await f.pool.query("SELECT content FROM source_messages WHERE id='edited'")).rows[0].content,"");
  await processPr(f.pool,f.config,g.github,"one",true);
  assert.equal(g.writes(),0);assert.equal((await f.pool.query("SELECT reason FROM pr_actions")).rows[0].reason,"source-superseded");
  await processPr(f.pool,f.config,g.github,"edited",true);
  assert.equal(g.writes(),0);
  assert.equal((await f.pool.query("SELECT status FROM pr_requests WHERE event_id='edited'")).rows[0].status,"ignored");
 }finally{await f.close();}
});
test("replaying legacy ignored PR sources outside watched groups records skipped results",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();
 try{
  const events=[message("legacy-ignored-one"),message("legacy-ignored-two")];
  for(const event of events){
   await storeMessage(f.pool,f.config,event);
   await f.pool.query("UPDATE source_messages SET content=$2 WHERE id=$1",
    [event.id,"https://github.com/example/project/pull/123/changes"]);
   await f.pool.query("INSERT INTO pr_requests(event_id,status,refs) VALUES($1,'ignored','[]')",
    [event.id]);
  }
  const removed=structuredClone(f.config);removed.feishu.chatIds=["oc_other"];
  g.github.pull=async()=>{assert.fail("Out-of-scope replay must not read GitHub");};
  g.github.reviews=async()=>{assert.fail("Out-of-scope replay must not read reviews");};
  for(const event of events)await processPr(f.pool,f.config,g.github,event.id,true,()=>removed);
  const requests=(await f.pool.query("SELECT status,refs FROM pr_requests ORDER BY event_id")).rows;
  assert.equal(requests.length,2);
  for(const request of requests){
   assert.equal(request.status,"identified");
   assert.deepEqual(request.refs,[{owner:"example",repo:"project",number:123}]);
  }
  const actions=(await f.pool.query("SELECT status,reason FROM pr_actions ORDER BY id")).rows;
  assert.deepEqual(actions,[
   {status:"skipped",reason:"outside-groups"},{status:"skipped",reason:"outside-groups"}
  ]);
  for(const event of events)await processPr(f.pool,f.config,g.github,event.id,true,()=>removed);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM pr_actions")).rows[0].n,2);
  assert.equal(g.writes(),0);
 }finally{await f.close();}
});
test("dry-run never writes; removing a watched group and invalid reload fail closed",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();
 try{
  await storeMessage(f.pool,f.config,message("one"));await processPr(f.pool,f.config,g.github,"one",false);
  assert.equal(g.writes(),0);assert.equal((await f.pool.query("SELECT status FROM pr_actions")).rows[0].status,"dry-run");
  let calls=0;
  await processPr(f.pool,f.config,g.github,"one",true,()=>{if(++calls===3)throw new Error("Invalid configuration fields: github.repositories");return f.config;});
  assert.equal(g.writes(),0);assert.equal((await f.pool.query("SELECT status FROM pr_actions WHERE mode='live'")).rows[0].status,"failed");
  const removed=structuredClone(f.config);removed.feishu.chatIds=["oc_other"];
  await processPr(f.pool,f.config,g.github,"one",true,()=>removed);assert.equal(g.writes(),0);
 }finally{await f.close();}
});
test("pause completes after an active write and prevents the next pending request",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();let release!:()=>void;let started!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});const writing=new Promise<void>(resolve=>{started=resolve;});
 const approve=g.github.approve;
 try{
  g.github.approve=async(ref,sha)=>{started();await gate;return approve(ref,sha);};
  await storeMessage(f.pool,f.config,message("one"));const processing=processPr(f.pool,f.config,g.github,"one",true);
  await writing;let paused=false;
  const pause=changeControl(f.pool,async c=>{await c.query("UPDATE assistant_controls SET paused=true");}).then(()=>{paused=true;});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(paused,false);
  release();await processing;await pause;assert.equal(g.writes(),1);
  await storeMessage(f.pool,f.config,message("two",124));await processPr(f.pool,f.config,g.github,"two",true);assert.equal(g.writes(),1);
  assert.equal((await f.pool.query("SELECT reason FROM pr_actions WHERE event_id='two'")).rows[0].reason,"paused");
 }finally{release();await f.close();}
});
test("notification delivery remains disabled without the explicit send flag",opts,async()=>{
 const {deliverNotifications}=await import("../src/services/reminders/notify.js");
 const f=await fixture();const prior=process.env.SEND_FEISHU;delete process.env.SEND_FEISHU;
 try{
  f.config.feishu.notifications.chatId="oc_notice";
  await f.pool.query("INSERT INTO notifications(key,text) VALUES('test','fake test notice')");
  // cliPath='unused' would fail if a child were launched.
  await deliverNotifications(f.pool,f.config);
  assert.equal((await f.pool.query("SELECT status FROM notifications")).rows[0].status,"pending");
 }finally{if(prior===undefined)delete process.env.SEND_FEISHU;else process.env.SEND_FEISHU=prior;await f.close();}
});
test("notification timeout persists target and checks it before any retry after config change",opts,async()=>{
 const {deliverNotifications}=await import("../src/services/reminders/notify.js");
 const {mkdtemp,writeFile,chmod,readFile,rm}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");const {join}=await import("node:path");
 const f=await fixture();const prior=process.env.SEND_FEISHU;process.env.SEND_FEISHU="1";
 const dir=await mkdtemp(join(tmpdir(),"hou-ge-notify-"));const cli=join(dir,"fake-cli"),log=join(dir,"writes");
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async()=>new Response(JSON.stringify({code:0,tenant_access_token:"fake-tenant-token",expire:7200}));
 try{
  await writeFile(cli,`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv;if(args.includes('+messages-send')){fs.appendFileSync(${JSON.stringify(log)},'write');process.exit(1);}if(args[args.indexOf('--chat-id')+1]!=='oc_original')process.exit(2);console.log(JSON.stringify({ok:true,data:{messages:[]}}));\n`);
  await chmod(cli,0o700);f.config.feishu.cliPath=cli;f.config.feishu.notifications.chatId="oc_original";
  await f.pool.query("INSERT INTO notifications(key,text) VALUES('test','fake test notice')");
  await deliverNotifications(f.pool,f.config);
  assert.equal((await f.pool.query("SELECT status,target_chat_id FROM notifications")).rows[0].status,"uncertain");
  f.config.feishu.notifications.chatId="oc_other";
  await deliverNotifications(f.pool,f.config);
  assert.equal((await f.pool.query("SELECT target_chat_id FROM notifications")).rows[0].target_chat_id,"oc_original");
  assert.equal(await readFile(log,"utf8"),"write");
 }finally{globalThis.fetch=originalFetch;if(prior===undefined)delete process.env.SEND_FEISHU;else process.env.SEND_FEISHU=prior;await rm(dir,{recursive:true,force:true});await f.close();}
});
test("unknown notifications do not starve new delivery and reconciliation errors back off",opts,async()=>{
 const {deliverNotifications}=await import("../src/services/reminders/notify.js");
 const f=await fixture();const prior=process.env.SEND_FEISHU;process.env.SEND_FEISHU="1";
 try {
  f.config.feishu.notifications.chatId="oc_original";
  await f.pool.query(`INSERT INTO notifications(key,text,status,target_chat_id)
   SELECT 'unknown:'||i,'unknown','uncertain','oc_original' FROM generate_series(1,20) i`);
  await f.pool.query("INSERT INTO notifications(key,text) VALUES('new:1','new pending')");
  let sends=0,checks=0;
  const ports={send:async()=>{sends++;return {data:{message_id:"om_sent"}};},
   pull:async()=>{checks++;if(checks===1)throw new Error("injected history error");return [];}};
  await deliverNotifications(f.pool,f.config,ports);
  assert.equal(sends,1);assert.equal(checks,20);
  assert.equal((await f.pool.query("SELECT status FROM notifications WHERE key='new:1'")).rows[0].status,"sent");
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM notifications WHERE status='uncertain' AND check_attempts=1 AND next_check_at>now()")).rows[0].n,20);
  await deliverNotifications(f.pool,f.config,ports);assert.equal(sends,1);assert.equal(checks,20);
  await f.pool.query("UPDATE notifications SET check_attempts=7,next_check_at=now()-interval '1 second' WHERE key='unknown:1'");
  await deliverNotifications(f.pool,f.config,ports);
  assert.equal((await f.pool.query("SELECT status FROM notifications WHERE key='unknown:1'")).rows[0].status,"manual_review");
  const app=buildApp(f.pool,()=>f.config);
  try {
   const headers={authorization:`Bearer ${f.config.runtime.webToken}`};
   const page=await app.inject({method:"GET",url:"/api/notification-review?limit=1",headers});
   assert.equal(page.statusCode,200);assert.equal(page.json().items.length,1);assert.ok(page.json().nextBefore);
   assert.equal((await app.inject({method:"GET",url:"/api/notification-review?before=bad",headers})).statusCode,400);
  } finally {await app.close();}
 } finally {if(prior===undefined)delete process.env.SEND_FEISHU;else process.env.SEND_FEISHU=prior;await f.close();}
});
test("report and notification intent commit atomically and preserve the original target",opts,async()=>{
 const {generateReport}=await import("../src/services/reports/generate.js");
 const f=await fixture();
 try {
  f.config.feishu.notifications.chatId="oc_original";
  await f.pool.query(`CREATE FUNCTION fail_notice() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$;
   CREATE TRIGGER fail_notice BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION fail_notice()`);
  await assert.rejects(generateReport(f.pool,f.config,"daily",true),/injected failure/);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM reports")).rows[0].n,0);
  await f.pool.query("DROP TRIGGER fail_notice ON notifications");
  const [first,second]=await Promise.all([generateReport(f.pool,f.config,"daily",true),generateReport(f.pool,f.config,"daily",true)]);
  assert.equal(first.id,second.id);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM reports")).rows[0].n,1);
  const notices=(await f.pool.query("SELECT * FROM notifications")).rows;assert.equal(notices.length,1);assert.equal(notices[0].target_chat_id,"oc_original");
  assert.deepEqual((await f.pool.query("SELECT notification_intent FROM reports")).rows[0].notification_intent,{enabled:true,target:"oc_original"});
  f.config.feishu.notifications.chatId="oc_new";
  await generateReport(f.pool,f.config,"daily",true);
  assert.equal((await f.pool.query("SELECT target_chat_id FROM notifications")).rows[0].target_chat_id,"oc_original");
  await f.pool.query("DELETE FROM notifications");
  await generateReport(f.pool,f.config,"daily",true);
  const restored=(await f.pool.query("SELECT status,target_chat_id FROM notifications")).rows[0];
  assert.equal(restored.status,"manual_review");assert.equal(restored.target_chat_id,"oc_original");
  await f.pool.query("DELETE FROM notifications");
  await f.pool.query("UPDATE reports SET notification_intent=NULL");
  await generateReport(f.pool,f.config,"daily",true);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM notifications")).rows[0].n,0);
 } finally {await f.close();}
});
test("a head change before writing is rechecked and approval targets the settled current version",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();const original=g.github.pull;let reads=0;
 try{
  g.github.pull=async(ref)=>{const p=await original(ref);if(++reads>=2)p.head.sha="sha2";return p;};
  await storeMessage(f.pool,f.config,message("one"));await processPr(f.pool,f.config,g.github,"one",true);
  assert.equal(g.writes(),1);assert.equal(g.reviews[0].commit_id,"sha2");
  const action=(await f.pool.query("SELECT * FROM pr_actions WHERE status='approved'")).rows[0];assert.equal(action.head_sha,"sha2");
 }finally{await f.close();}
});
test("a bare PR link approves an open target; merged targets and messages without links do not",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();
 try{
  await storeMessage(f.pool,f.config,{...message("bare"),content:"https://github.com/example/project/pull/123/changes"});
  await processPr(f.pool,f.config,g.github,"bare",true);
  assert.equal(g.writes(),1);
  g.pull.merged=true;
  await storeMessage(f.pool,f.config,{...message("merged-link"),content:"分享 https://github.com/example/project/pull/124"});
  await processPr(f.pool,f.config,g.github,"merged-link",true);
  assert.equal(g.writes(),1);
  assert.equal((await f.pool.query("SELECT reason FROM pr_actions WHERE event_id='merged-link'")).rows[0].reason,"merged");
  assert.equal(await storeMessage(f.pool,f.config,{...message("no-link"),content:"请 approve 上面那个"}),false);
  assert.equal(g.writes(),1);
  assert.equal((await f.pool.query("SELECT 1 FROM source_messages WHERE id='no-link'")).rowCount,0);
  assert.equal((await f.pool.query("SELECT 1 FROM outbox WHERE payload->>'eventId'='no-link'")).rowCount,0);
 }finally{await f.close();}
});
