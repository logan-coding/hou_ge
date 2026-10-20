import {test} from "node:test";
import assert from "node:assert/strict";
import {CliError,retryMessageRead} from "../src/integrations/feishu/read-retry.js";

const network = () => new CliError("DNS unavailable",4,"network","transport");
test("message reads recover with bounded exponential waits and jitter",async()=>{
  const waits:number[]=[];let attempts=0;
  const result=await retryMessageRead(async()=>{
    if(++attempts<4)throw network();
    return "recovered";
  },async ms=>{waits.push(ms);});
  assert.equal(result,"recovered");
  assert.equal(attempts,4);
  assert.equal(waits.length,3);
  for(const [i,base] of [1000,3000,7000].entries()){
    assert.ok(waits[i]>=base && waits[i]<=base+250);
  }
});
test("message reads stop after three retries and preserve the final error",async()=>{
  const waits:number[]=[];let attempts=0;const error=network();
  await assert.rejects(retryMessageRead(async()=>{
    attempts++;throw error;
  },async ms=>{waits.push(ms);}),e=>e===error);
  assert.equal(attempts,4);assert.equal(waits.length,3);
});
test("permission failures, invalid output and unrelated CLI exits are not retried",async()=>{
  for(const error of [
    new CliError("Denied",4,"permission","forbidden"),
    new CliError("Auth unavailable",3,"auth","expired"),
    new CliError("Unexpected exit",2,"network","transport"),
    new Error("CLI returned invalid JSON")
  ]){
    let attempts=0;
    await assert.rejects(retryMessageRead(async()=>{
      attempts++;throw error;
    },async()=>{assert.fail("Unexpected retry");}),e=>e===error);
    assert.equal(attempts,1);
  }
});
