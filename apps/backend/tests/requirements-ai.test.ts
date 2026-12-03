import {test} from "node:test";
import assert from "node:assert/strict";
import {structured,StructuredFailure} from "../src/modules/requirements/ai/call.js";

test("model usage includes correction calls and never invents missing usage",async()=>{
 let n=0;
 const result=await structured(async()=>({text:++n===1?"not json":'{"ok":true}',stopReason:"stop",usage:{input:10,output:2,totalTokens:12}}),"prompt",{},v=>v);
 assert.deepEqual(result.usage,{input:20,output:4,totalTokens:24});
 n=0;
 const unknown=await structured(async()=>({text:++n===1?"not json":'{"ok":true}',stopReason:"stop",usage:n===1?null:{input:10,output:2,totalTokens:12}}),"prompt",{},v=>v);
 assert.equal(unknown.usage,null);
 await assert.rejects(structured(async()=>({text:"invalid",stopReason:"stop",usage:{input:3,output:1,totalTokens:4}}),"prompt",{},v=>v),
  (error:unknown)=>error instanceof StructuredFailure && error.usage?.totalTokens===8 && !error.message.includes("invalid"));
});

test("analysis must include at least one cited finding",async()=>{
 const {analysisSchema}=await import("../src/modules/requirements/ai/schemas.js");
 assert.equal(analysisSchema.safeParse({summary:"没有依据",findings:[],gaps:[]}).success,false);
});
