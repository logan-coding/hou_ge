import {test} from "node:test";
import assert from "node:assert/strict";
import {testConfig} from "./fixtures.js";
import {schema} from "../src/config/load.js";
import {runAgent} from "../src/runtime/pi/agent.js";
function config(baseUrl?:string){
 return {...testConfig(),model:{enabled:true,provider:"anthropic" as const,baseUrl,modelId:"claude-sonnet-4-6",apiKey:"fake-model-key",timeoutSeconds:10}};
}
test("model base URL is optional and permits HTTP(S) gateways only",()=>{
 for(const url of [undefined,"","https://gateway.example/anthropic","http://127.0.0.1:8080"]){
  assert.equal(schema.safeParse(config(url)).success,true);
 }
 for(const url of ["file:///tmp/model","not-a-url","https://user:pass@gateway.example","https://gateway.example?key=secret","https://gateway.example/#fragment"]){
  assert.equal(schema.safeParse(config(url)).success,false,url);
 }
});
test("PI sends requests to the configured Anthropic base URL and returns model text",async()=>{
 const original=globalThis.fetch;let called=false;
 globalThis.fetch=async(input,init)=>{
  called=true;
  const request=input instanceof Request ? input : new Request(input,init);
  assert.equal(request.url.split("?")[0],"https://gateway.example/anthropic/v1/messages");
  assert.equal(request.headers.get("x-api-key"),"fake-model-key");
  const body=JSON.parse(await request.text());assert.equal(body.model,"claude-sonnet-4-6");
  const events=[
   ["message_start",{type:"message_start",message:{id:"msg_test",type:"message",role:"assistant",model:"claude-sonnet-4-6",content:[],stop_reason:null,usage:{input_tokens:1,output_tokens:0}}}],
   ["content_block_start",{type:"content_block_start",index:0,content_block:{type:"text",text:""}}],
   ["content_block_delta",{type:"content_block_delta",index:0,delta:{type:"text_delta",text:"报告正常"}}],
   ["content_block_stop",{type:"content_block_stop",index:0}],
   ["message_delta",{type:"message_delta",delta:{stop_reason:"end_turn"},usage:{output_tokens:2}}],
   ["message_stop",{type:"message_stop"}]
  ];
  return new Response(events.map(([event,data])=>`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(""),{headers:{"content-type":"text/event-stream"}});
 };
 try{assert.equal(await runAgent(schema.parse(config("https://gateway.example/anthropic/")),"生成报告","facts",[],1),"报告正常");assert.equal(called,true);}
 finally{globalThis.fetch=original;}
});

test("OpenAI-compatible transport uses configured URL, custom model and bearer key",async()=>{
 const original=globalThis.fetch;let called=false;
 globalThis.fetch=async(input,init)=>{
  called=true;
  const request=input instanceof Request?input:new Request(input,init);
  assert.equal(request.url,"https://gateway.example/v1/chat/completions");
  assert.equal(request.headers.get("authorization"),"Bearer fake-model-key");
  const body=JSON.parse(await request.text());assert.equal(body.model,"custom-chat-model");assert.equal(body.stream,true);
  const chunks=[
   {id:"chat_test",object:"chat.completion.chunk",created:1,model:body.model,choices:[{index:0,delta:{role:"assistant",content:"报告正常"},finish_reason:null}]},
   {id:"chat_test",object:"chat.completion.chunk",created:1,model:body.model,choices:[{index:0,delta:{},finish_reason:"stop"}],usage:{prompt_tokens:1,completion_tokens:2,total_tokens:3}}
  ];
  return new Response(chunks.map(c=>`data: ${JSON.stringify(c)}\n\n`).join("")+"data: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}});
 };
 try{
  const c=schema.parse({...config("https://gateway.example/v1/"),model:{...config().model,provider:"openai",baseUrl:"https://gateway.example/v1/",modelId:"custom-chat-model"}});
  assert.equal(await runAgent(c,"生成报告","facts",[],1),"报告正常");assert.equal(called,true);
 }finally{globalThis.fetch=original;}
});
