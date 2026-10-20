import {test} from "node:test";
import assert from "node:assert/strict";
import {hydrateMessages} from "../src/integrations/feishu/message-metadata.js";
import {normalizeMessage} from "../src/integrations/feishu/normalize.js";

function raw(id:string,overrides:Record<string,unknown>={}){
 return {message_id:id,chat_id:"oc_test",create_time:"1792405135053",update_time:"1792405135053",
  deleted:false,sender:{id:"ou_user",sender_type:"user"},body:{content:JSON.stringify({text:"https://github.com/example/project/pull/123"})},...overrides};
}
const response=(items:unknown[])=>({ok:true,identity:"user",data:{items}});
test("raw message metadata preserves same-minute start boundaries and the matching content snapshot",async()=>{
 const messages=await hydrateMessages([{message_id:"om_new",create_time:"2026-10-19 18:18",content:"stale search content"}],"oc_test",
  async()=>response([raw("om_new")]));
 const event=normalizeMessage(messages[0]);
 assert.equal(event.createdAt,"2026-10-19T10:18:55.053Z");
 assert.ok(new Date(event.createdAt)>new Date("2026-10-19T10:18:47Z"));
 assert.match(event.content,/github.com/);assert.doesNotMatch(event.content,/stale/);
 assert.equal(event.metadataVersion,1);
 const old=await hydrateMessages([{message_id:"om_old"}],"oc_test",
  async()=>response([raw("om_old",{create_time:"1792405110000",update_time:"1792405110000"})]));
 assert.ok(new Date(normalizeMessage(old[0]).createdAt)<new Date("2026-10-19T10:18:47Z"));
});
test("hydration batches at 50, tolerates response order and preserves requested order",async()=>{
 const messages=Array.from({length:51},(_,i)=>({message_id:`om_${i}`}));
 const batches:string[][]=[];
 const result=await hydrateMessages(messages,"oc_test",async ids=>{
  batches.push(ids);return response(ids.toReversed().map(id=>raw(id)));
 });
 assert.deepEqual(batches.map(b=>b.length),[50,1]);
 assert.deepEqual(result.map(m=>m.message_id),messages.map(m=>m.message_id));
});
test("incomplete, wrong-identity and imprecise metadata fail closed",async()=>{
 for(const envelope of [
  response([]),response([raw("om_other")]),response([raw("om_one"),raw("om_one")]),
  {ok:false,identity:"user",data:{items:[raw("om_one")]}},
  {ok:true,identity:"bot",data:{items:[raw("om_one")]}},
  response([raw("om_one",{chat_id:"oc_other"})]),
  response([raw("om_one",{create_time:"2026-10-19 18:18"})]),
  response([raw("om_one",{update_time:undefined})]),
  response([raw("om_one",{body:{}})])
 ])await assert.rejects(hydrateMessages([{message_id:"om_one"}],"oc_test",async()=>envelope),/metadata/);
});
test("deletion is an empty revision even if the API retains original body content",async()=>{
 const result=await hydrateMessages([{message_id:"om_deleted"}],"oc_test",
  async()=>response([raw("om_deleted",{deleted:true,update_time:"1792405195053"})]));
 assert.equal(normalizeMessage(result[0]).content,"");
});
test("bot history hydration preserves the selected identity",async()=>{
 const result=await hydrateMessages([{message_id:"om_bot"}],"oc_test",
  async()=>({ok:true,identity:"bot",data:{items:[raw("om_bot")]}}),"bot");
 assert.equal(result[0].message_id,"om_bot");
 await assert.rejects(hydrateMessages([{message_id:"om_bot"}],"oc_test",
  async()=>response([raw("om_bot")]),"bot"),/metadata/);
});
