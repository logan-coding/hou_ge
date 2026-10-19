import {test} from "node:test";
import assert from "node:assert/strict";
import {GitHub,type Review} from "../src/integrations/github/client.js";
import {testConfig} from "./fixtures.js";
const ref={owner:"example",repo:"project",number:123};
test("GitHub reviews paginate completely and approve pins the exact commit without merge",async()=>{
 const calls:{path:string;method:string;body:unknown}[]=[];
 class Fake extends GitHub{
  override async request<T>(path:string,method="GET",body?:unknown):Promise<T>{
   calls.push({path,method,body});
   if(method==="POST")return {id:1,state:"APPROVED",commit_id:"sha1",user:{login:"reviewer"}} as T;
   if(path.endsWith("page=1"))return Array.from({length:100},(_,i)=>({id:i,state:"COMMENTED",commit_id:"sha1",user:{login:"other"}})) as T;
   return [{id:101,state:"APPROVED",commit_id:"sha1",user:{login:"reviewer"}}] as T;
  }
 }
 const github=new Fake(testConfig());
 const reviews:Review[]=await github.reviews(ref);assert.equal(reviews.length,101);
 await github.approve(ref,"sha1");
 assert.equal(calls.length,3);assert.equal(calls[2].method,"POST");
 assert.equal((calls[2].body as {commit_id:string}).commit_id,"sha1");
 assert.equal((calls[2].body as {event:string}).event,"APPROVE");
 assert.match((calls[2].body as {body:string}).body,/Code was not reviewed/);
 assert.ok(calls.every(call=>!call.path.includes("merge")));
});
