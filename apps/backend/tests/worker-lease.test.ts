import {test} from "node:test";
import assert from "node:assert/strict";
import type {Pool} from "pg";
import {acquireWorkerLease,WorkerAlreadyRunningError} from "../src/runtime/jobs/worker-lease.js";

function fakePool(acquired: boolean, fail?: "connect" | "setup") {
  const calls: string[] = [];
  const client = {
    query: async (sql: string) => {
      calls.push(sql);
      if (sql.includes("set_config") && fail === "setup") throw new Error("setup failed");
      return {rows:[{acquired}]};
    },
    release: (destroy?: boolean) => calls.push(`release:${destroy}`)
  };
  const pool = {
    connect: async () => {if (fail === "connect") throw new Error("connect failed"); return client;},
    end: async () => {calls.push("end");}
  } as unknown as Pool;
  return {pool,client,calls};
}
test("duplicate startup destroys its session and closes its pool immediately",async()=>{
  const f=fakePool(false);
  await assert.rejects(acquireWorkerLease(f.pool),WorkerAlreadyRunningError);
  assert.deepEqual(f.calls.slice(-2),["release:true","end"]);
});
test("connection failure closes the worker pool",async()=>{
  const f=fakePool(false,"connect");
  await assert.rejects(acquireWorkerLease(f.pool),/connect failed/);
  assert.deepEqual(f.calls,["end"]);
});
test("failure after acquiring the lease destroys the lock-holding session",async()=>{
  const f=fakePool(true,"setup");
  await assert.rejects(acquireWorkerLease(f.pool),/setup failed/);
  assert.deepEqual(f.calls.slice(-2),["release:true","end"]);
});
test("successful acquisition identifies its session and retains the pool",async()=>{
  const f=fakePool(true);
  assert.equal(await acquireWorkerLease(f.pool),f.client);
  assert.ok(f.calls.some(sql=>sql.includes("application_name")));
  assert.ok(!f.calls.includes("end"));
});
