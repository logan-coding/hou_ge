import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {fixture,databaseUrl} from "./fixtures.js";
import {root,schemaV2} from "../src/config/load.js";
import {buildApp} from "../src/api/app.js";
import {processRequirementRun} from "../src/modules/requirements/jobs/process.js";
import {progressFacts,localToday} from "../src/modules/requirements/repositories/analyses.js";
import type {ModelCall} from "../src/modules/requirements/ai/call.js";
const opts={skip:!databaseUrl};
const model={enabled:true,provider:"openai" as const,modelId:"test",apiKey:"not-real",timeoutSeconds:5};
function cfg(runtime:any,enabled=false){return schemaV2.parse({schemaVersion:2,features:{prApproval:false,requirements:true},runtime,...(enabled?{model}: {})});}
function modelAnswer(value:unknown):ModelCall{return async()=>({text:JSON.stringify(value),stopReason:"stop",usage:null});}
function item(fragmentId:string,evidence:string,title:string,overrides:Record<string,unknown>={}) {
 return {fragmentId,evidence,intent:"new",targetId:null,candidateIds:[],fields:{title:{value:title,evidence}},suggestions:[],...overrides};
}
async function setup(enabled=false) {
 const f=await fixture();const config=cfg(f.config.runtime,enabled);const app=buildApp(f.pool,()=>config);
 const request=async(method:string,url:string,body?:Record<string,unknown>)=>app.inject({method:method as "GET"|"POST"|"PATCH",url,
  headers:{authorization:`Bearer ${config.runtime.webToken}`},...(body===undefined?{}:{payload:body})});
 return {...f,config,app,request,done:async()=>{await app.close();await f.close();}};
}

test("requirements-only manual CRUD, completion isolation, request replay and version conflicts",opts,async()=>{
 const f=await setup();
 try {
  assert.equal((await f.request("GET","/api/settings")).statusCode,200);
  assert.equal((await f.request("GET","/api/reports")).statusCode,404);
  assert.equal((await f.request("GET","/api/requirements/not-an-id")).statusCode,400);
  assert.equal((await f.request("GET","/api/requirements/9999999999999999999")).statusCode,400);
  const created=await f.request("POST","/api/requirements",{requestKey:"create-001",content:{title:"需求一",acceptance:"标准"},progress:"准备中",dueOn:"2026-12-02"});
  assert.equal(created.statusCode,201);const one=created.json().requirement;assert.equal(one.status,"todo");assert.equal(one.version,1);assert.ok(one.progressUpdatedAt);assert.equal(one.dueOn,"2026-12-02");
  assert.equal((await f.request("POST","/api/requirements",{requestKey:"create-001",content:{title:"其他"}})).statusCode,409);
  for(const body of [{status:"done"},{completedAt:"2026-01-01"},{actor:"human"}]) {
    assert.equal((await f.request("PATCH",`/api/requirements/${one.id}`,{requestKey:`illegal-${Object.keys(body)[0]}`,expectedVersion:1,...body})).statusCode,400);
  }
  const edited=await f.request("PATCH",`/api/requirements/${one.id}`,{requestKey:"edit-0001",expectedVersion:1,content:{acceptance:""}});
  assert.equal(edited.statusCode,200);assert.equal(edited.json().requirement.manualProtected.acceptance,true);
  assert.equal(edited.json().requirement.progressUpdatedAt,one.progressUpdatedAt);assert.equal(edited.json().requirement.dueOn,"2026-12-02");
  assert.equal((await f.request("POST",`/api/requirements/${one.id}/complete`,{requestKey:"stale-001",expectedVersion:1})).statusCode,409);
  const complete={requestKey:"finish-01",expectedVersion:2,note:"人工确认"};
  const done=await f.request("POST",`/api/requirements/${one.id}/complete`,complete);
  assert.equal(done.statusCode,200);assert.equal(done.json().requirement.status,"done");assert.ok(done.json().requirement.completedAt);
  assert.equal((await f.request("PATCH",`/api/requirements/${one.id}`,{requestKey:"edit-done",expectedVersion:3,status:"todo"})).statusCode,409);
  assert.equal((await f.request("POST",`/api/requirements/${one.id}/reopen`,{requestKey:"reopen-01",expectedVersion:3})).statusCode,200);
  assert.equal((await f.request("POST",`/api/requirements/${one.id}/complete`,complete)).json().requirement.status,"done");
  const detail=(await f.request("GET",`/api/requirements/${one.id}`)).json();assert.equal(detail.requirement.status,"todo");
  assert.equal(detail.requirement.completedAt,null);assert.equal(detail.events.filter((e:any)=>e.kind==="complete").length,1);
  assert.equal((await f.request("GET","/api/requirements?q=需求一&status=todo")).json().total,1);
  assert.equal((await f.request("POST","/api/requirements",{requestKey:"new-done-1",content:{title:"x"},status:"done"})).statusCode,400);
 } finally {await f.done();}
});

test("organizing multiple items and duplicate delivery never grants AI management privileges",opts,async()=>{
 const f=await setup(true);
 try {
  const source="需求 A：支持导出；需求 B：支持检索。已完成";
  const response=await f.request("POST","/api/requirement-inputs",{requestKey:"input-001",text:source});assert.equal(response.statusCode,202);
  const {runId,inputId}=response.json();
  const output={items:[item("a","需求 A：支持导出","导出"),item("b","需求 B：支持检索","检索")]};
  await processRequirementRun(f.pool,f.config,runId,modelAnswer(output));await processRequirementRun(f.pool,f.config,runId,modelAnswer(output));
  const list=(await f.request("GET","/api/requirements")).json();assert.equal(list.total,2);assert.ok(list.items.every((r:any)=>r.status==="todo" && r.progress===""));
  assert.equal((await f.request("GET",`/api/requirement-inputs/${inputId}`)).json().links.length,2);
  const bad=await f.request("POST","/api/requirement-inputs",{requestKey:"input-bad",text:source});
  await processRequirementRun(f.pool,f.config,bad.json().runId,modelAnswer({items:[item("bad","需求 A：支持导出","导出",{status:"done"})]}));
  assert.equal((await f.request("GET",`/api/requirement-runs/${bad.json().runId}`)).json().status,"failed");
  assert.equal((await f.request("GET","/api/requirements")).json().total,2);
  const bogus=await f.request("POST","/api/requirement-inputs",{requestKey:"input-evil",text:source});
  await processRequirementRun(f.pool,f.config,bogus.json().runId,modelAnswer({items:[item("evil","不存在的来源","虚构")]}));
  assert.equal((await f.request("GET",`/api/requirement-runs/${bogus.json().runId}`)).json().status,"failed");
 } finally {await f.done();}
});

test("concurrent human corrections and completed items become proposals instead of AI overwrites",opts,async()=>{
 const f=await setup(true);
 try {
  const original=(await f.request("POST","/api/requirements",{requestKey:"manual-001",content:{title:"人工标题",acceptance:""}})).json().requirement;
  const text="新标题与验收要求";
  const submitted=(await f.request("POST","/api/requirement-inputs",{requestKey:"material-1",targetId:original.id,text})).json();
  let release!:()=>void,called!:()=>void;const started=new Promise<void>(r=>called=r),gate=new Promise<void>(r=>release=r);
  const output={items:[item("f",text,"新标题",{intent:"existing",targetId:original.id,fields:{title:{value:"新标题",evidence:text},acceptance:{value:"验收要求",evidence:text,basis:"explicit"}}})]};
  const processing=processRequirementRun(f.pool,f.config,submitted.runId,async()=>{called();await gate;return {text:JSON.stringify(output),stopReason:"stop",usage:null};});
  await started;
  assert.equal((await f.request("POST",`/api/requirements/${original.id}/complete`,{requestKey:"finish-002",expectedVersion:1})).statusCode,200);
  release();await processing;
  const detail=(await f.request("GET",`/api/requirements/${original.id}`)).json();
  assert.equal(detail.requirement.status,"done");assert.equal(detail.requirement.content.title,"人工标题");assert.equal(detail.requirement.content.acceptance,"");
  assert.equal(detail.proposals.length,1);
  const p=detail.proposals[0];
  assert.equal((await f.request("POST",`/api/requirement-proposals/${p.id}/resolve`,{requestKey:"adopt-001",action:"accept",expectedVersion:2})).statusCode,200);
  const after=(await f.request("GET",`/api/requirements/${original.id}`)).json().requirement;
  assert.equal(after.status,"done");assert.equal(after.content.title,"新标题");assert.equal(after.manualProtected.title,true);
 } finally {await f.done();}
});

test("ambiguous associations need confirmation and stale candidates cannot be selected",opts,async()=>{
 const f=await setup(true);
 try {
  const a=(await f.request("POST","/api/requirements",{requestKey:"create-a1",content:{title:"A"}})).json().requirement;
  const b=(await f.request("POST","/api/requirements",{requestKey:"create-b1",content:{title:"B"}})).json().requirement;
  const submitted=(await f.request("POST","/api/requirement-inputs",{requestKey:"ambiguous1",text:"可能是 A 或 B"})).json();
  await processRequirementRun(f.pool,f.config,submitted.runId,modelAnswer({items:[item("f","可能是 A 或 B","补充",{intent:"ambiguous",candidateIds:[a.id,b.id]})]}));
  const input=(await f.request("GET",`/api/requirement-inputs/${submitted.inputId}`)).json();assert.equal(input.links.length,0);assert.equal(input.proposals.length,1);
  await f.request("PATCH",`/api/requirements/${a.id}`,{requestKey:"change-a1",expectedVersion:1,progress:"进行中"});
  const stale=await f.request("POST",`/api/requirement-proposals/${input.proposals[0].id}/resolve`,{requestKey:"resolve-a",action:"link",targetId:a.id,expectedVersion:2});
  assert.equal(stale.statusCode,409);
  const accepted=await f.request("POST",`/api/requirement-proposals/${input.proposals[0].id}/resolve`,{requestKey:"resolve-b",action:"link",targetId:b.id,expectedVersion:1});
  assert.equal(accepted.statusCode,200);assert.equal(accepted.json().requirement.id,b.id);
 } finally {await f.done();}
});

test("progress facts use Shanghai local day, and late analysis is stale without mutating facts",opts,async()=>{
 assert.equal(localToday(new Date("2026-12-01T16:01:00Z")),"2026-12-02");
 assert.equal(progressFacts({status:"doing",progress:"",blocker:"",due_on:"2026-12-02"},"2026-12-02").overdue,false);
 assert.equal(progressFacts({status:"doing",progress:"",blocker:"",due_on:"2026-12-01"},"2026-12-02").overdue,true);
 assert.equal(progressFacts({status:"done",progress:"",blocker:"",due_on:"2026-12-01"},"2026-12-02").overdue,false);
 const f=await setup(true);
 try {
  const req=(await f.request("POST","/api/requirements",{requestKey:"progress-c",content:{title:"进度"}})).json().requirement;
  const run=(await f.request("POST",`/api/requirements/${req.id}/analyses`,{requestKey:"progress-a",expectedVersion:1,kind:"progress"})).json();
  let release!:()=>void,called!:()=>void;const started=new Promise<void>(r=>called=r),gate=new Promise<void>(r=>release=r);
  const processing=processRequirementRun(f.pool,f.config,run.runId,async()=>{called();await gate;return {text:JSON.stringify({summary:"信息不足",findings:[{type:"fact",text:"无进展",citations:[{source:"requirement",id:req.id,quote:"进度"}]}],gaps:["缺少进展"]}),stopReason:"stop",usage:null};});
  await started;await f.request("PATCH",`/api/requirements/${req.id}`,{requestKey:"progress-e",expectedVersion:1,progress:"人工进展"});release();await processing;
  const detail=(await f.request("GET",`/api/requirements/${req.id}`)).json();assert.equal(detail.requirement.progress,"人工进展");
  assert.equal(detail.analyses.length,1);assert.equal(detail.analyses[0].stale,true);
 } finally {await f.done();}
});

test("reorganization, stale attempt tokens, disabled models and PR cleanup stay isolated",opts,async()=>{
 const f=await setup(true);
 try {
  const text="新建导出功能";
  const first=(await f.request("POST","/api/requirement-inputs",{requestKey:"repeat-001",text})).json();
  await processRequirementRun(f.pool,f.config,first.runId,modelAnswer({items:[item("one",text,"导出")]}));
  const retried=(await f.request("POST",`/api/requirement-inputs/${first.inputId}/retry`,{requestKey:"retry-0001"})).json();
  await processRequirementRun(f.pool,f.config,retried.runId,modelAnswer({items:[item("changed",text,"导出功能（建议）")]}));
  const input=(await f.request("GET",`/api/requirement-inputs/${first.inputId}`)).json();
  assert.equal((await f.request("GET","/api/requirements")).json().total,1);assert.equal(input.proposals.filter((p:any)=>p.state==="pending").length,1);
  const second=(await f.request("POST","/api/requirement-inputs",{requestKey:"stale-run1",text})).json();
  let release!:()=>void,called!:()=>void;const started=new Promise<void>(r=>called=r),gate=new Promise<void>(r=>release=r);
  const work=processRequirementRun(f.pool,f.config,second.runId,async()=>{called();await gate;return {text:JSON.stringify({items:[item("late",text,"迟到")]}),stopReason:"stop",usage:null};});
  await started;await f.pool.query("UPDATE requirement_ai_runs SET attempt_token=NULL,status='queued' WHERE id=$1",[second.runId]);release();await work;
  assert.equal((await f.request("GET","/api/requirements")).json().total,1);
  const {previewDeletion,deleteData}=await import("../src/services/data/manage.js");
  await f.pool.query(`INSERT INTO outbox(job_name,payload,sent_at) VALUES ('requirement.organize','{}',now()-interval '2 days'),('pr.process','{}',now()-interval '2 days')`);
  const preview=await previewDeletion(f.pool,{kinds:["outbox"],before:new Date(Date.now()-86400000).toISOString()},f.config.runtime.webToken);
  await deleteData(f.pool,{token:preview.token,confirmation:"删除"},f.config.runtime.webToken);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM outbox WHERE job_name='requirement.organize' AND sent_at IS NOT NULL")).rows[0].n,1);
  assert.equal((await f.request("POST","/api/requirement-inputs",{requestKey:"too-large-1",text:"字".repeat(20001)})).statusCode,413);
 } finally {await f.done();}
 const disabled=await setup(false);
 try {
  const input=(await disabled.request("POST","/api/requirement-inputs",{requestKey:"disabled-1",text:"人工材料"})).json();
  assert.equal(input.status,"waiting_configuration");
  assert.equal((await disabled.pool.query("SELECT count(*)::int AS n FROM outbox WHERE job_name LIKE 'requirement.%'")).rows[0].n,0);
 } finally {await disabled.done();}
});

test("independent pg-boss worker publishes only requirement jobs without Feishu or GitHub",{...opts,timeout:30000},async()=>{
 const f=await setup(true);const originalFetch=globalThis.fetch;let stop:(()=>Promise<void>)|undefined,calls=0;
 try {
  const text="独立后台生成需求";
  const submitted=(await f.request("POST","/api/requirement-inputs",{requestKey:"worker-001",text})).json();
  await f.pool.query("INSERT INTO outbox(job_name,payload) VALUES('pr.process',$1)",[JSON.stringify({eventId:"do-not-publish"})]);
  globalThis.fetch=async(input,init)=>{
   const request=input instanceof Request?input:new Request(input,init);assert.equal(request.url,"https://api.openai.com/v1/chat/completions");calls++;
   const body=await request.json() as {messages:{content:string}[];model:string;max_tokens:number};
   assert.equal(body.max_tokens,4096);
   const system=body.messages.map(m=>m.content).join(" ");
   const answer=system.includes("需求内容整理器")?{items:[item("worker",text,"独立后台")]}:
    {summary:"等待更多信息",findings:[{type:"fact",text:"有需求标题",citations:[{source:"requirement",id:"1",quote:"独立后台"}]}],gaps:["缺少细节"]};
   const chunks=[{id:"test",object:"chat.completion.chunk",created:1,model:body.model,choices:[{index:0,delta:{role:"assistant",content:JSON.stringify(answer)},finish_reason:null}]},
    {id:"test",object:"chat.completion.chunk",created:1,model:body.model,choices:[{index:0,delta:{},finish_reason:"stop"}],usage:{prompt_tokens:1,completion_tokens:2,total_tokens:3}}];
   return new Response(chunks.map(c=>`data: ${JSON.stringify(c)}\n\n`).join("")+"data: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}});
  };
  const {startRequirementsWorker}=await import("../src/modules/requirements/jobs/worker.js");
  stop=await startRequirementsWorker(f.config,f.pool);
  const deadline=Date.now()+18000;let status="";
  while(Date.now()<deadline){status=(await f.pool.query("SELECT status FROM requirement_ai_runs WHERE id=$1",[submitted.runId])).rows[0].status;if(status==="succeeded"||status==="failed")break;await new Promise(r=>setTimeout(r,100));}
  assert.equal(status,"succeeded");assert.ok(calls>=1);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM requirements")).rows[0].n,1);
  assert.equal((await f.pool.query("SELECT sent_at FROM outbox WHERE job_name='pr.process'")).rows[0].sent_at,null);
 } finally {if(stop)await stop();globalThis.fetch=originalFetch;await f.app.close();await f.close(Boolean(stop));}
});

test("AI cannot migrate an existing requirement across projects without human confirmation",opts,async()=>{
 const f=await setup(true);
 try {
  const text="项目甲的需求";
  const first=(await f.request("POST","/api/requirement-inputs",{requestKey:"project-in1",text})).json();
  await processRequirementRun(f.pool,f.config,first.runId,modelAnswer({items:[item("one",text,"需求",{fields:{title:{value:"需求",evidence:text},project:{value:"项目甲",evidence:text}}})]}));
  const req=(await f.request("GET","/api/requirements")).json().items[0];assert.equal(req.content.project,"项目甲");assert.equal(req.manualProtected.project,undefined);
  const addText="项目乙补充信息";
  const next=(await f.request("POST","/api/requirement-inputs",{requestKey:"project-in2",text:addText,targetId:req.id})).json();
  await processRequirementRun(f.pool,f.config,next.runId,modelAnswer({items:[item("two",addText,"需求",{intent:"existing",targetId:req.id,
   fields:{project:{value:"项目乙",evidence:addText}}})]}));
  const detail=(await f.request("GET",`/api/requirements/${req.id}`)).json();
  assert.equal(detail.requirement.content.project,"项目甲");assert.equal(detail.proposals[0].data.fields.project,"项目乙");
 } finally {await f.done();}
});

test("owner boundaries, duplicate concurrent submissions, and truncated outputs fail closed",opts,async()=>{
 const f=await setup(true);
 try {
  const other=(await f.pool.query(`INSERT INTO requirements(owner_id,content) VALUES('other-owner','{"title":"私有"}') RETURNING id::text`)).rows[0].id;
  assert.equal((await f.request("GET",`/api/requirements/${other}`)).statusCode,404);
  assert.equal((await f.request("POST","/api/requirement-inputs",{requestKey:"other-src1",text:"跨账户",targetId:other})).statusCode,404);
  const data={requestKey:"concurrent-1",text:"并发材料"};
  const results=await Promise.all(Array.from({length:5},()=>f.request("POST","/api/requirement-inputs",data)));
  assert.ok(results.every(r=>r.statusCode===202 && r.json().runId===results[0].json().runId));
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM requirement_inputs")).rows[0].n,1);
  let calls=0;
  await processRequirementRun(f.pool,f.config,results[0].json().runId,async()=>{calls++;return {text:JSON.stringify({items:[item("truncated","并发材料","不可应用")]}),stopReason:"length",usage:null};});
  assert.equal(calls,2);assert.equal((await f.request("GET",`/api/requirement-runs/${results[0].json().runId}`)).json().status,"failed");
  assert.equal((await f.request("GET","/api/requirements")).json().total,0);
  await assert.rejects(f.pool.query(`INSERT INTO requirement_inputs(id,owner_id,text,target_id) VALUES(gen_random_uuid(),'installation','x',$1)`,[other]),/foreign key/);
 } finally {await f.done();}
});

test("late earlier analysis cannot replace the newest same-version result and invented citations fail",opts,async()=>{
 const f=await setup(true);
 try {
  const req=(await f.request("POST","/api/requirements",{requestKey:"anal-create",content:{title:"分析测试"}})).json().requirement;
  const first=(await f.request("POST",`/api/requirements/${req.id}/analyses`,{requestKey:"analysis-01",expectedVersion:1,kind:"progress"})).json();
  const second=(await f.request("POST",`/api/requirements/${req.id}/analyses`,{requestKey:"analysis-02",expectedVersion:1,kind:"progress"})).json();
  const result=(summary:string)=>({summary,findings:[{type:"fact",text:"需求已记录",citations:[{source:"requirement",id:req.id,quote:"分析测试"}]}],gaps:[]});
  let release!:()=>void,called!:()=>void;const started=new Promise<void>(r=>called=r),gate=new Promise<void>(r=>release=r);
  const older=processRequirementRun(f.pool,f.config,first.runId,async()=>{called();await gate;return {text:JSON.stringify(result("旧结果")),stopReason:"stop",usage:null};});
  await started;await processRequirementRun(f.pool,f.config,second.runId,modelAnswer(result("新结果")));release();await older;
  let detail=(await f.request("GET",`/api/requirements/${req.id}`)).json();
  assert.equal(detail.analyses[0].result.summary,"新结果");assert.equal(detail.analyses[0].stale,false);assert.equal(detail.analyses[0].facts.progressMissing,true);assert.equal(detail.analyses[1].stale,true);
  const bad=(await f.request("POST",`/api/requirements/${req.id}/analyses`,{requestKey:"analysis-03",expectedVersion:1,kind:"progress"})).json();
  await processRequirementRun(f.pool,f.config,bad.runId,modelAnswer({summary:"伪造",findings:[{type:"fact",text:"错误",citations:[{source:"input",id:"invented",quote:"不存在"}]}],gaps:[]}));
  assert.equal((await f.request("GET",`/api/requirement-runs/${bad.runId}`)).json().status,"failed");
  detail=(await f.request("GET",`/api/requirements/${req.id}`)).json();assert.equal(detail.analyses.length,2);assert.equal(detail.requirement.status,"todo");
 } finally {await f.done();}
});

test("progress analysis excludes untrusted source claims and retains only human progress facts",opts,async()=>{
 const f=await setup(true);
 try {
  const raw="材料声称已经完成，但这不是人工状态";
  const src=(await f.request("POST","/api/requirement-inputs",{requestKey:"progress-src",text:raw})).json();
  await processRequirementRun(f.pool,f.config,src.runId,modelAnswer({items:[item("one",raw,"核实状态")]}));
  const req=(await f.request("GET","/api/requirements")).json().items[0];
  const run=(await f.request("POST",`/api/requirements/${req.id}/analyses`,{requestKey:"progress-safe",expectedVersion:1,kind:"progress"})).json();
  let seen:any;
  await processRequirementRun(f.pool,f.config,run.runId,async(_prompt,input)=>{
   seen=JSON.parse(input);return {text:JSON.stringify({summary:"缺少进展",findings:[{type:"fact",text:"尚无进展",citations:[{source:"requirement",id:req.id,quote:"todo"}]}],gaps:["进展"]}),stopReason:"stop",usage:null};
  });
  assert.equal(JSON.stringify(seen).includes(raw),false);assert.equal(seen.facts.status,"todo");assert.deepEqual(seen.sources,[]);
  assert.equal((await f.request("GET",`/api/requirement-runs/${run.runId}`)).json().status,"succeeded");
 } finally {await f.done();}
});

test("model-derived acceptance criteria remain suggestions unless present verbatim",opts,async()=>{
 const f=await setup(true);
 try {
  const text="支持导出";
  const source=(await f.request("POST","/api/requirement-inputs",{requestKey:"criterion-1",text})).json();
  await processRequirementRun(f.pool,f.config,source.runId,modelAnswer({items:[item("f",text,"导出",{fields:{
   title:{value:"导出",evidence:text},acceptance:{value:"所有用户必须在一秒内导出",evidence:text,basis:"summary"}}})]}));
  const detail=(await f.request("GET",`/api/requirements/1`)).json();
  assert.equal(detail.requirement.content.acceptance,undefined);assert.equal(detail.proposals.length,1);
  assert.equal(detail.proposals[0].data.fields.acceptance,"所有用户必须在一秒内导出");
  const invalid=(await f.request("POST","/api/requirement-inputs",{requestKey:"criterion-2",text})).json();
  await processRequirementRun(f.pool,f.config,invalid.runId,modelAnswer({items:[item("x",text,"导出",{fields:{title:{value:"不存在",evidence:text,basis:"explicit"}}})]}));
  assert.equal((await f.request("GET",`/api/requirement-runs/${invalid.runId}`)).json().status,"failed");
 } finally {await f.done();}
});

test("explicit internal identifiers are scoped to unambiguous source fragments and old candidates",opts,async()=>{
 const f=await setup(true);
 try {
  for(let i=1;i<=21;i++)await f.pool.query(`INSERT INTO requirements(owner_id,content,updated_at)
   VALUES('installation',$1,now()+$2*interval '1 second')`,[JSON.stringify({title:`事项${i}`,description:"原内容"}),i]);
  const text="需求 #1：核对报表。另一个独立事项：开发登录。";
  const first=(await f.request("POST","/api/requirement-inputs",{requestKey:"fragment-ambiguous",text})).json();
  await processRequirementRun(f.pool,f.config,first.runId,modelAnswer({items:[item("other","另一个独立事项：开发登录。","登录",
   {intent:"ambiguous",targetId:"1",candidateIds:["1","21"],fields:{description:{value:"开发登录",evidence:"另一个独立事项：开发登录。"}}})]}));
  let result=(await f.request("GET",`/api/requirement-inputs/${first.inputId}`)).json();
  assert.equal(result.links.length,0);assert.equal(result.proposals.length,1);
  assert.equal((await f.request("GET","/api/requirements/1")).json().requirement.content.description,"原内容");
  const overbroad=(await f.request("POST","/api/requirement-inputs",{requestKey:"overbroad-evidence",text})).json();
  await processRequirementRun(f.pool,f.config,overbroad.runId,modelAnswer({items:[item("whole",text,"登录",
   {intent:"existing",targetId:"1",candidateIds:["1"],fields:{description:{value:"开发登录",evidence:"另一个独立事项：开发登录。"}}})]}));
  const overbroadResult=(await f.request("GET",`/api/requirement-inputs/${overbroad.inputId}`)).json();
  assert.equal(overbroadResult.links.length,0);assert.equal(overbroadResult.proposals.length,1);
  const oldText="需求编号 #1：补充报表说明";
  const second=(await f.request("POST","/api/requirement-inputs",{requestKey:"old-explicit-id",text:oldText})).json();
  let candidates:string[]=[];
  await processRequirementRun(f.pool,f.config,second.runId,async(_prompt,input)=>{
   candidates=JSON.parse(input).candidates.map((v:any)=>v.id);
   return {text:JSON.stringify({items:[item("old",oldText,"事项1",{intent:"existing",targetId:"1",candidateIds:["1"],
    fields:{description:{value:"补充报表说明",evidence:oldText}}})]}),stopReason:"stop",usage:null};
  });
  assert.ok(candidates.includes("1"));
  result=(await f.request("GET",`/api/requirement-inputs/${second.inputId}`)).json();
  assert.equal(result.runs[0].status,"succeeded");assert.equal(result.links[0].requirement_id,"1");
  const missingText="需求 #999999：补充说明";
  const missing=(await f.request("POST","/api/requirement-inputs",{requestKey:"missing-explicit",text:missingText})).json();
  await processRequirementRun(f.pool,f.config,missing.runId,modelAnswer({items:[item("missing",missingText,"尚未确认的事项")]}));
  const pending=(await f.request("GET",`/api/requirement-inputs/${missing.inputId}`)).json();
  assert.equal(pending.links.length,0);assert.equal(pending.proposals.length,1);
  assert.equal((await f.request("GET","/api/requirements")).json().total,21);
 } finally {await f.done();}
});

test("linking preserves protected fields and carries deferred model suggestions for explicit review",opts,async()=>{
 const f=await setup(true);
 try {
  const original=(await f.request("POST","/api/requirements",{requestKey:"protect-title",content:{title:"人工标题"}})).json().requirement;
  const text="可能是新的账号中心";
  const submitted=(await f.request("POST","/api/requirement-inputs",{requestKey:"link-deferred",text})).json();
  await processRequirementRun(f.pool,f.config,submitted.runId,modelAnswer({items:[item("amb",text,"新标题",
   {intent:"ambiguous",candidateIds:[original.id],suggestions:[{field:"acceptance",value:"验证建议",reason:"人工确认"}]})]}));
  const before=(await f.request("GET",`/api/requirement-inputs/${submitted.inputId}`)).json();
  const link=await f.request("POST",`/api/requirement-proposals/${before.proposals[0].id}/resolve`,
   {requestKey:"link-only-01",action:"link",targetId:original.id,expectedVersion:1});
  assert.equal(link.statusCode,200);assert.equal(link.json().requirement.content.title,"人工标题");
  const detail=(await f.request("GET",`/api/requirements/${original.id}`)).json();
  assert.equal(detail.requirement.content.title,"人工标题");
  assert.ok(detail.proposals.some((p:any)=>p.data.fields.title==="新标题"));
  assert.ok(detail.proposals.some((p:any)=>p.data.fields.acceptance==="验证建议"));
  const insufficient=(await f.request("POST","/api/requirement-inputs",{requestKey:"insufficient-source",text:"尚无标题的想法"})).json();
  await processRequirementRun(f.pool,f.config,insufficient.runId,modelAnswer({items:[item("insufficient","尚无标题的想法","忽略",
   {intent:"insufficient",fields:{},suggestions:[{field:"acceptance",value:"保留的建议",reason:"待确认"}]})]}));
  const missing=(await f.request("GET",`/api/requirement-inputs/${insufficient.inputId}`)).json();
  assert.equal(missing.proposals[0].data.deferredSuggestions[0].fields.acceptance,"保留的建议");
  const created=await f.request("POST",`/api/requirement-proposals/${missing.proposals[0].id}/resolve`,
   {requestKey:"insufficient-create",action:"create",title:"人工补充标题"});
  assert.equal(created.statusCode,200);assert.equal(created.json().requirement.content.title,"人工补充标题");
  const createdDetail=(await f.request("GET",`/api/requirements/${created.json().requirement.id}`)).json();
  assert.ok(createdDetail.proposals.some((p:any)=>p.data.fields.acceptance==="保留的建议"));
 } finally {await f.done();}
});

test("reorganization matches stable source evidence rather than model fragment identifiers",opts,async()=>{
 const f=await setup(true);
 try {
  const text="第一个事项：安排预算。第二个事项：开发登录。";
  const source=(await f.request("POST","/api/requirement-inputs",{requestKey:"stable-evidence",text})).json();
  await processRequirementRun(f.pool,f.config,source.runId,modelAnswer({items:[
   item("a","第一个事项：安排预算。","安排预算"),item("b","第二个事项：开发登录。","开发登录")]}));
  const before=(await f.request("GET",`/api/requirement-inputs/${source.inputId}`)).json();
  const budget=before.links.find((v:any)=>v.title==="安排预算").requirement_id;
  const login=before.links.find((v:any)=>v.title==="开发登录").requirement_id;
  const retry=(await f.request("POST",`/api/requirement-inputs/${source.inputId}/retry`,{requestKey:"stable-retry"})).json();
  await processRequirementRun(f.pool,f.config,retry.runId,modelAnswer({items:[
   item("a","第二个事项：开发登录。","登录功能"),item("b","第一个事项：安排预算。","预算工作")]}));
  const after=(await f.request("GET",`/api/requirement-inputs/${source.inputId}`)).json();
  assert.ok(after.proposals.some((p:any)=>p.requirement_id===login&&p.data.fields.title==="登录功能"));
  assert.ok(after.proposals.some((p:any)=>p.requirement_id===budget&&p.data.fields.title==="预算工作"));
 } finally {await f.done();}
});

test("worker configuration failure is recoverable and orphaned queued runs are reconciled",{...opts,timeout:30000},async()=>{
 const f=await setup(true);let stop:(()=>Promise<void>)|undefined,manager:import("pg-boss").PgBoss|undefined;
 try {
  const {startRequirementsWorker,reconcileQueuedRuns}=await import("../src/modules/requirements/jobs/worker.js");
  let broken=true;stop=await startRequirementsWorker(f.config,f.pool,()=>{
   if(broken)throw new Error("Invalid model config");
   return f.config;
  });
  const input=(await f.request("POST","/api/requirement-inputs",{requestKey:"queue-config-1",text:"等待配置修复"})).json();
  const deadline=Date.now()+12000;let status="";
  while(Date.now()<deadline){status=(await f.pool.query("SELECT status FROM requirement_ai_runs WHERE id=$1",[input.runId])).rows[0].status;
   if(status==="waiting_configuration")break;await new Promise(r=>setTimeout(r,100));}
  assert.equal(status,"waiting_configuration");
  broken=false;
  const retry=await f.request("POST",`/api/requirement-inputs/${input.inputId}/retry`,{requestKey:"queue-config-retry"});
  assert.equal(retry.statusCode,202);
  const orphan=(await f.request("POST","/api/requirement-inputs",{requestKey:"queue-orphan-1",text:"孤立排队"})).json();
  await f.pool.query("UPDATE outbox SET sent_at=now() WHERE payload->>'runId'=$1",[orphan.runId]);
  await f.pool.query("UPDATE requirement_ai_runs SET updated_at=now()-interval '5 minutes' WHERE id=$1",[orphan.runId]);
  const recovered=await Promise.all([reconcileQueuedRuns(f.pool),reconcileQueuedRuns(f.pool)]);
  assert.equal(recovered[0]+recovered[1],1);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM outbox WHERE payload->>'runId'=$1 AND sent_at IS NULL",[orphan.runId])).rows[0].n,1);
  await reconcileQueuedRuns(f.pool);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM outbox WHERE payload->>'runId'=$1 AND sent_at IS NULL",[orphan.runId])).rows[0].n,1);
  await f.pool.query("UPDATE outbox SET sent_at=now() WHERE payload->>'runId'=$1",[orphan.runId]);
  await f.pool.query("UPDATE requirement_ai_runs SET queue_recovery_count=3,updated_at=now()-interval '5 minutes' WHERE id=$1",[orphan.runId]);
  await reconcileQueuedRuns(f.pool);
  assert.equal((await f.pool.query("SELECT status FROM requirement_ai_runs WHERE id=$1",[orphan.runId])).rows[0].status,"failed");
  const {PgBoss}=await import("pg-boss");manager=new PgBoss(f.config.runtime.databaseUrl);await manager.start();
  const liveInput=(await f.pool.query(`INSERT INTO requirement_inputs(id,owner_id,text) VALUES(gen_random_uuid(),'installation','已有队列') RETURNING id`)).rows[0].id;
  const liveRun=(await f.pool.query(`INSERT INTO requirement_ai_runs(id,owner_id,kind,input_id,status,updated_at)
   VALUES(gen_random_uuid(),'installation','organize',$1,'queued',now()-interval '5 minutes') RETURNING id`,[liveInput])).rows[0].id;
  await manager.send("requirement.organize",{runId:liveRun},{startAfter:300});
  await reconcileQueuedRuns(f.pool);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM outbox WHERE payload->>'runId'=$1",[liveRun])).rows[0].n,0);
  assert.equal((await f.pool.query("SELECT status FROM requirement_ai_runs WHERE id=$1",[liveRun])).rows[0].status,"queued");
 } finally {if(manager)await manager.stop();if(stop)await stop();await f.app.close();await f.close(Boolean(stop));}
});

test("materials and pending proposals remain reachable through stable cursors",opts,async()=>{
 const f=await setup();
 try {
  await f.pool.query(`INSERT INTO requirement_inputs(id,owner_id,text,created_at)
   SELECT gen_random_uuid(),'installation','材料'||i,now() FROM generate_series(1,101) i`);
  const seen=new Set<string>();let cursor:string|undefined;
  do {
   const url=`/api/requirement-inputs?limit=40${cursor?`&cursor=${encodeURIComponent(cursor)}`:""}`;
   const result=(await f.request("GET",url)).json();
   for(const row of result.items){assert.ok(!seen.has(row.id));seen.add(row.id);}
   cursor=result.nextCursor;
  } while(cursor);
  assert.equal(seen.size,101);
  assert.equal((await f.request("GET","/api/requirement-inputs?q=材料101")).json().items.length,1);
  const input=(await f.request("POST","/api/requirement-inputs",{requestKey:"many-proposals",text:"待处理"})).json();
  await f.pool.query(`INSERT INTO requirement_update_proposals(id,owner_id,input_id,run_id,kind,data,state,created_at)
   SELECT gen_random_uuid(),'installation',$1,$2,'new','{"fields":{"title":"事项"}}'::jsonb,
   CASE WHEN i<=100 THEN 'rejected' ELSE 'pending' END,now()+i*interval '1 second' FROM generate_series(1,102) i`,[input.inputId,input.runId]);
  const current=(await f.request("GET",`/api/requirement-inputs/${input.inputId}`)).json();
  assert.equal(current.proposals.filter((p:any)=>p.state==="pending").length,2);
  const first=(await f.request("GET",`/api/requirement-proposals?inputId=${input.inputId}&state=pending&limit=1`)).json();
  assert.equal(first.items.length,1);assert.ok(first.nextCursor);
  const next=(await f.request("GET",`/api/requirement-proposals?inputId=${input.inputId}&state=pending&limit=1&cursor=${encodeURIComponent(first.nextCursor)}`)).json();
  assert.equal(next.items.length,1);assert.notEqual(next.items[0].id,first.items[0].id);assert.equal(next.nextCursor,null);
 } finally {await f.done();}
});

test("requirement source and event history remains accessible beyond the first page",opts,async()=>{
 const f=await setup();
 try {
  const req=(await f.request("POST","/api/requirements",{requestKey:"history-create",content:{title:"历史"}})).json().requirement;
  await f.pool.query(`INSERT INTO requirement_events(owner_id,requirement_id,version,actor_type,actor,kind,changes,created_at)
   SELECT 'installation',$1,i+1,'human','test','history','{}'::jsonb,now() FROM generate_series(1,105) i`,[req.id]);
  const source=(await f.request("POST","/api/requirement-inputs",{requestKey:"history-source",text:"source"})).json();
  await f.pool.query(`WITH ins AS (
   INSERT INTO requirement_inputs(id,owner_id,text,created_at)
   SELECT gen_random_uuid(),'installation','来源'||i,now() FROM generate_series(1,101) i RETURNING id
  ) INSERT INTO requirement_input_links(owner_id,input_id,fragment_id,requirement_id,evidence,run_id)
   SELECT 'installation',id,'f',$1,'来源',$2 FROM ins`,[req.id,source.runId]);
  for(const [kind,total] of [["sources",101],["events",106]] as const) {
   const seen=new Set<string>();let cursor:string|undefined;
   do {
    const url=`/api/requirements/${req.id}/history?kind=${kind}&limit=40${cursor?`&cursor=${encodeURIComponent(cursor)}`:""}`;
    const response=await f.request("GET",url);assert.equal(response.statusCode,200);
    const result=response.json();for(const row of result.items){assert.ok(!seen.has(row.id));seen.add(row.id);}cursor=result.nextCursor;
   } while(cursor);
   assert.equal(seen.size,total);
  }
 } finally {await f.done();}
});

test("reliability migration preserves existing reports, notifications and queued runs",opts,async()=>{
 const f=await fixture();
 try {
  await f.pool.query(`DROP INDEX notifications_pending_delivery,notifications_reconciliation,requirement_outbox_unsent_run;
   ALTER TABLE notifications DROP COLUMN check_attempts,DROP COLUMN next_check_at;
   ALTER TABLE reports DROP COLUMN notification_intent;
   ALTER TABLE requirement_ai_runs DROP COLUMN queue_recovery_count;`);
  await f.pool.query(`INSERT INTO reports(kind,start_at,end_at,facts,content)
   VALUES('daily','2026-01-01','2026-01-02','{}','保留旧报告')`);
  await f.pool.query(`INSERT INTO notifications(key,text,status,target_chat_id)
   VALUES('legacy-key','旧通知','uncertain','oc_old')`);
  const input=(await f.pool.query(`INSERT INTO requirement_inputs(id,owner_id,text)
   VALUES(gen_random_uuid(),'installation','旧材料') RETURNING id`)).rows[0].id;
  const run=(await f.pool.query(`INSERT INTO requirement_ai_runs(id,owner_id,kind,input_id,status)
   VALUES(gen_random_uuid(),'installation','organize',$1,'queued') RETURNING id`,[input])).rows[0].id;
  await f.pool.query(await readFile(resolve(root,"apps/backend/migrations/010_review_reliability.sql"),"utf8"));
  const report=(await f.pool.query("SELECT content,notification_intent FROM reports")).rows[0];
  assert.equal(report.content,"保留旧报告");assert.equal(report.notification_intent,null);
  const notification=(await f.pool.query("SELECT text,status,target_chat_id,check_attempts FROM notifications")).rows[0];
  assert.deepEqual(notification,{text:"旧通知",status:"uncertain",target_chat_id:"oc_old",check_attempts:0});
  const recovered=(await f.pool.query("SELECT status,queue_recovery_count FROM requirement_ai_runs WHERE id=$1",[run])).rows[0];
  assert.deepEqual(recovered,{status:"queued",queue_recovery_count:0});
 } finally {await f.close();}
});
