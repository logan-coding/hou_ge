import {test} from "node:test";
import assert from "node:assert/strict";
import {requirementApi} from "../../web/src/features/requirements/api.js";
import {buildDraftPatch,formContentKeys,toDraft} from "../../web/src/features/requirements/editor.js";
import type {Requirement} from "../../../packages/contracts/src/requirements.js";

test("draft patches retain the editing base and only include the user's changes",()=>{
 const base:Requirement={id:"1",content:{title:"原始标题",tags:["a"]},manualProtected:{},fieldSources:{},status:"todo",
  priority:null,dueOn:null,progress:"",blocker:"",progressUpdatedAt:null,completedAt:null,completedBy:null,
  version:1,createdAt:"",updatedAt:""};
 const draft=toDraft(base);draft.progress="新进展";
 const remotelyUpdated={...base,version:2,content:{...base.content,title:"他人修改"}};
 assert.deepEqual(buildDraftPatch(base,draft),{expectedVersion:1,progress:"新进展"});
 assert.notDeepEqual(buildDraftPatch(remotelyUpdated,draft),buildDraftPatch(base,draft));
});

test("requirement form hides legacy scope and acceptance fields without changing saved values",()=>{
 assert.deepEqual(formContentKeys,["title","background","goal","description","project","tags"]);
 const base:Requirement={id:"1",content:{title:"标题",inScope:"原包含",outOfScope:"原不包含",acceptance:"原标准"},
  manualProtected:{},fieldSources:{},status:"todo",priority:null,dueOn:null,progress:"",blocker:"",progressUpdatedAt:null,
  completedAt:null,completedBy:null,version:1,createdAt:"2026-12-03T01:00:00Z",updatedAt:""};
 const draft=toDraft(base);draft.progress="新进展";
 assert.deepEqual(buildDraftPatch(base,draft),{expectedVersion:1,progress:"新进展"});
 assert.equal(draft.content.inScope,"原包含");
 assert.equal(draft.content.outOfScope,"原不包含");
 assert.equal(draft.content.acceptance,"原标准");
});

test("failed browser writes reuse request keys without saving material plaintext",async()=>{
 const originalFetch=globalThis.fetch,oldStorage=globalThis.sessionStorage;
 const store=new Map<string,string>();const keys:string[]=[];let attempt=0;
 const storage={getItem:(key:string)=>store.get(key)??null,setItem:(key:string,value:string)=>{store.set(key,value);},removeItem:(key:string)=>{store.delete(key);},
  clear:()=>store.clear(),key:(index:number)=>[...store.keys()][index]??null,get length(){return store.size;}};
 Object.defineProperty(globalThis,"sessionStorage",{value:storage,configurable:true});
 globalThis.fetch=async(_input,init)=>{const body=JSON.parse(String(init?.body));keys.push(body.requestKey);if(++attempt===1)throw new Error("network");return new Response('{}',{status:200});};
 try {
  const data={text:"敏感原始材料"};await assert.rejects(requirementApi("token","requirement-inputs","POST",data),/network/);
  assert.equal(store.size,1);assert.equal(JSON.stringify([...store]).includes(data.text),false);
  await requirementApi("token","requirement-inputs","POST",data);assert.equal(keys[0],keys[1]);assert.equal(store.size,0);
  await requirementApi("token","requirement-inputs","POST",data);assert.notEqual(keys[1],keys[2]);
 } finally {globalThis.fetch=originalFetch;Object.defineProperty(globalThis,"sessionStorage",{value:oldStorage,configurable:true});}
});
