import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";

const source=readFileSync(fileURLToPath(new URL("../src/runtime/jobs/worker.ts",import.meta.url)),"utf8");

test("runtime status tracks unresolved errors by task and clears them after success",()=>{
  assert.match(source,/activeErrors:Record<string,\{message:string;at:string\}>/);
  assert.match(source,/activeErrors = \{\.\.\.runtime\.activeErrors,\[scope\]:\{message,at:now\}\}/);
  assert.match(source,/delete activeErrors\[scope\]/);
  assert.match(source,/runtime\.lastErrorResolvedAt = new Date\(\)\.toISOString\(\)/);
});

test("PR, report, notification, outbox and GitHub sync outcomes update their own alert scope",()=>{
  for(const scope of ["pr","report","notification","sync"]){
    assert.match(source,new RegExp(`clearRuntimeError\\(\\"${scope}\\"\\)`),`${scope} success is not cleared`);
  }
  assert.match(source,/loop\(2, async \(\) => \{[\s\S]*?finally \{ c\.release\(\); \}\n    \},false,"outbox"\);/);
  assert.match(source,/saveRuntime\(error,"pr"\)/);
  assert.match(source,/saveRuntime\(error,"report"\)/);
  assert.match(source,/saveRuntime\(error,"notification"\)/);
});

test("GitHub sync keeps failures until the whole round succeeds",()=>{
  assert.match(source,/const failures:string\[\]=\[\];/);
  assert.match(source,/failures\.push\(`PR \$\{ref\.owner\}\/\$\{ref\.repo\}#\$\{ref\.number\}: \$\{redact\(config,error\)\}`\)/);
  assert.match(source,/if \(failures\.length\) throw new Error\(`GitHub 状态同步失败/);
  const syncLoop=source.slice(source.indexOf("loop(initial.github.syncIntervalSeconds"));
  assert.ok(syncLoop.indexOf("if (failures.length)")<syncLoop.indexOf('clearRuntimeError("sync")'),
    "sync errors must remain until all PRs in the round succeed");
});

test("a successful worker startup resolves a persisted generic error without hiding active task errors",()=>{
  assert.match(source,/runtime\.ready = true;\n    if \(runtime\.lastError\) runtime\.lastErrorResolvedAt = new Date\(\)\.toISOString\(\);/);
  assert.match(source,/activeErrors:\{\},feishu:\{status:"starting",consecutiveFailures:0\}/);
});
