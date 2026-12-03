import {test} from "node:test";
import assert from "node:assert/strict";
import {prHealth,workerHealth} from "../../web/src/assistantHealth.js";

test("assistant health detects missing workers, failures and stale heartbeats",()=>{
 const runtime={ready:true,heartbeat:new Date().toISOString()};
 assert.deepEqual(workerHealth(true,runtime),{healthy:true,label:"运行中"});
 for(const state of [workerHealth(false,runtime),workerHealth(true,undefined),
  workerHealth(true,{ready:false}),workerHealth(true,{ready:true,heartbeat:"2020-01-01T00:00:00Z"}),
  workerHealth(true,{...runtime,activeErrors:{jobs:"error"}}),workerHealth(true,runtime,"网络错误")])assert.equal(state.healthy,false);
 assert.deepEqual(prHealth(true,{...runtime,login:"",mode:"dry-run"},true),{healthy:false,label:"已暂停"});
});
