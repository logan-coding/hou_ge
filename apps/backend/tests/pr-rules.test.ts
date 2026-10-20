import { test } from "node:test";
import assert from "node:assert/strict";
import { requestRefs,allowed,currentApproval,ineligible } from "../src/agents/pr-approval/rules.js";
import { normalizeMessage } from "../src/integrations/feishu/normalize.js";
const link = "https://github.com/flickering/ahamath/pull/123";
test("PR links trigger processing without approval wording",() => {
  assert.equal(requestRefs(`请 approve ${link}`).length,1);
  assert.equal(requestRefs(`分享 ${link}`).length,1);
  assert.equal(requestRefs(`不要 approve ${link}`).length,1);
  assert.equal(requestRefs(`请 approve ${link} ${link}`).length,1);
});
test("empty repositories allow any; nonempty repositories filter",() => {
  const ref = {owner:"other",repo:"project",number:1};
  assert.equal(allowed(ref,[]),true);
  assert.equal(allowed(ref,null),true);
  assert.equal(allowed(ref,undefined),true);
  assert.equal(allowed(ref,["flickering/ahamath"]),false);
});
test("old approval, dismissal and change request do not count as current approval",() => {
  const user = {login:"reviewer"};
  const approved = {id:1,state:"APPROVED",commit_id:"old",user};
  assert.equal(currentApproval([approved],"reviewer","new"),undefined);
  assert.equal(currentApproval([{...approved,state:"DISMISSED"}],"reviewer","old"),undefined);
  assert.equal(currentApproval([approved,{...approved,id:2,state:"CHANGES_REQUESTED"}],"reviewer","old"),undefined);
  assert.equal(currentApproval([approved,{...approved,id:2,state:"COMMENTED"}],"reviewer","old")?.id,1);
});
test("closed, merged, draft and own PR are skipped",() => {
  const p = {state:"open",merged:false,draft:false,user:{login:"author"},head:{sha:"x"},title:"x"};
  assert.equal(ineligible({...p,state:"closed"},"reviewer"),"closed");
  assert.equal(ineligible({...p,merged:true},"reviewer"),"merged");
  assert.equal(ineligible({...p,draft:true},"reviewer"),"draft");
  assert.equal(ineligible(p,"author"),"self-authored");
  assert.equal(ineligible(p,"reviewer"),undefined);
});
test("same message deduplicates across delivery IDs; edited content has a revision",() => {
  const raw = {chat_id:"oc_test",message_id:"om_test",create_time:"1791936000000",content:"hello"};
  assert.equal(normalizeMessage({...raw,event_id:"one"}).id,normalizeMessage({...raw,event_id:"two"}).id);
  assert.notEqual(normalizeMessage(raw).id,normalizeMessage({...raw,content:"edited"}).id);
});
test("PR links trigger regardless of surrounding wording; invalid targets do not",()=>{
  for(const prefix of ["don't approve", "do not approve", "请暂时不要approve", "别人说请 approve", "> 请 approve", "请看 approve 接口说明", "请问是否要 approve"]){
    assert.equal(requestRefs(`${prefix} ${link}`).length,1,prefix);
  }
  assert.equal(requestRefs(`帮我 approve ${link}`).length,1);
  assert.equal(requestRefs(`please approve ${link}`).length,1);
  assert.equal(requestRefs(`请 approve https://github.com/Other/Project/pull/0`).length,0);
});
test("real event envelope and rich text normalize to the same textual source",()=>{
  const event=normalizeMessage({event:{sender:{sender_id:{open_id:"ou_author"},sender_type:"user"},message:{chat_id:"oc_test",message_id:"om_event",create_time:"1791936000000",content:JSON.stringify({text:`请 approve ${link}`})}}});
  assert.equal(event.content,`请 approve ${link}`);assert.equal(event.senderId,"ou_author");
  const post=normalizeMessage({data:{message:{chat_id:"oc_test",message_id:"om_post",create_time:"1791936000",body:{content:JSON.stringify({zh_cn:{title:"",content:[[{tag:"text",text:"请 approve"},{tag:"a",text:"PR",href:link}]]}})}}}});
  assert.equal(requestRefs(post.content).length,1);assert.equal(post.createdAt,event.createdAt);
  assert.throws(()=>normalizeMessage({event:{sender:{sender_type:"app"},message:{}}}),/Ignored bot/);
});
test("user search minute timestamps use Shanghai timezone regardless of server timezone",()=>{
 const event=normalizeMessage({chat_id:"oc_test",message_id:"om_search",create_time:"2026-10-16 17:11",content:"请 approve "+link,sender:{id:"ou_author",sender_type:"user"}});
 assert.equal(event.createdAt,"2026-10-16T09:11:00.000Z");assert.equal(event.senderId,"ou_author");assert.equal(requestRefs(event.content).length,1);
});

test("only current-message valid PR links are targets; multiple links deduplicate",()=>{
 assert.equal(requestRefs(link).length,1);
 assert.equal(requestRefs("https://github.com/flickering/ahamath").length,0);
 assert.equal(requestRefs("https://github.com/flickering/ahamath/issues/123").length,0);
 assert.equal(requestRefs("请 approve").length,0);
 assert.deepEqual(requestRefs(`${link}/changes ${link} https://github.com/Other/Repo/pull/456`),[
  {owner:"flickering",repo:"ahamath",number:123},{owner:"other",repo:"repo",number:456}]);
});
test("PR URLs require the exact host, complete numeric segment and a recognized PR view",()=>{
 for(const url of [
  "https://github.com/example/project/pull/123oops",
  "https://github.com/example/project/pull/123.5",
  "https://github.com/example/project/pull/123/invalid",
  "https://github.com/example/project/pull/123/filesoops",
  "https://github.com/example/project/pull/123%2Foops",
  "https://github.com/example/project/pull/123/../124",
  "https://github.com/example/project/pull/123/%2e%2e/124",
  "https://%67ithub.com/example/project/pull/123",
  "https://github.com.evil.com/example/project/pull/123",
  "https://evil.example/https://github.com/example/project/pull/123",
  "https://github.com@evil.example/example/project/pull/123"
 ])assert.deepEqual(requestRefs(url),[],url);
 for(const suffix of ["","/","/files","/changes","/commits","/checks","?tab=files","#discussion_r1"]){
  assert.deepEqual(requestRefs(`https://github.com/example/project/pull/123${suffix}`),
   [{owner:"example",repo:"project",number:123}],suffix);
 }
 assert.equal(requestRefs("PR（https://github.com/example/project/pull/123），请处理。").length,1);
});
