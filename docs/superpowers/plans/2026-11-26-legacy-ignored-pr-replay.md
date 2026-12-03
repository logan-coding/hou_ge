# Legacy Ignored PR Replay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Repair the two October 19 ignored sources without restoring their former watched group or approving any PR.

**Architecture:** Parse stored sources even when their group is no longer watched. Keep the existing per-target scope checks and locks so replay records `skipped / outside-groups` without contacting GitHub; replay only the two selected historical messages through the existing outbox.

**Tech Stack:** TypeScript, Node.js 24, PostgreSQL, pg-boss, node:test.

---

### Task 1: Reproduce the stale ignored-source result

**Files:**
- Modify: `apps/backend/tests/pr-safety.integration.test.ts`
- Modify: `apps/backend/src/agents/pr-approval/process.ts`

- [ ] **Add the regression below before the existing removed-group test.**

```typescript
test("replaying legacy ignored PR sources outside watched groups records skipped results",opts,async()=>{
 const f=await fixture();const g=fakeGitHub();
 try{
  const events=[message("legacy-ignored-one"),message("legacy-ignored-two")];
  for(const event of events){
   await storeMessage(f.pool,f.config,event);
   await f.pool.query("UPDATE source_messages SET content=$2 WHERE id=$1",
    [event.id,"https://github.com/example/project/pull/123/changes"]);
   await f.pool.query("INSERT INTO pr_requests(event_id,status,refs) VALUES($1,'ignored','[]')",
    [event.id]);
  }
  const removed=structuredClone(f.config);removed.feishu.chatIds=["oc_other"];
  g.github.pull=async()=>{assert.fail("Out-of-scope replay must not read GitHub");};
  g.github.reviews=async()=>{assert.fail("Out-of-scope replay must not read reviews");};
  for(const event of events)await processPr(f.pool,f.config,g.github,event.id,true,()=>removed);
  const requests=(await f.pool.query("SELECT status,refs FROM pr_requests ORDER BY event_id")).rows;
  assert.equal(requests.length,2);
  for(const request of requests){
   assert.equal(request.status,"identified");
   assert.deepEqual(request.refs,[{owner:"example",repo:"project",number:123}]);
  }
  const actions=(await f.pool.query("SELECT status,reason FROM pr_actions ORDER BY id")).rows;
  assert.deepEqual(actions,[
   {status:"skipped",reason:"outside-groups"},{status:"skipped",reason:"outside-groups"}
  ]);
  for(const event of events)await processPr(f.pool,f.config,g.github,event.id,true,()=>removed);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM pr_actions")).rows[0].n,2);
  assert.equal(g.writes(),0);
 }finally{await f.close();}
});
```

- [ ] **Run the focused test against a dedicated `_test` database.** Set `TEST_DATABASE_URL` only for the test subprocess, then run `node --import tsx --test --test-name-pattern='replaying legacy ignored' apps/backend/tests/pr-safety.integration.test.ts`. Before the fix expect an assertion failure: `ignored` differs from `identified`.
- [ ] **Replace the early return in `processPr` with an explanatory log.** Preserve the initial configuration read and all later scope checks.

```typescript
  if (!latestConfig().feishu.chatIds.includes(event.chatId)) {
    log("来源群不在关注范围，将识别PR并记录跳过结果");
  }
```

- [ ] **Repeat the focused regression.** Expect both sources identified, two skipped actions, no remote reads or writes, and no duplicate actions after a second replay.
- [ ] **Run full validation.** Run `npm test` with the dedicated test database, `npm run typecheck`, and `git diff --check`. Database tests must not be skipped.

### Task 2: Deploy and repair only the selected history

**Files:**
- Modify: `docs/操作指南/PR审查助理运行.md`
- Modify: `docs/验证记录/PR审查助理.md`

- [ ] **Append this replay behavior to the recovery guide.**

```markdown
历史“未触发”来源也可按消息 ID 重放，使用当前链接识别规则。若来源群已移出关注范围，会补记“已跳过 / outside-groups”，不读取或批准该 PR；不会自动恢复旧群监控。
```

- [ ] **Restart the existing managed worker after tests pass.** Run `npm run worker:restart`, retaining its saved LIVE mode and disabled notifications. Confirm the current PID holds the worker lease and is ready.
- [ ] **Replay only the two October 19 messages.** Run `npm run replay -- --message-id` for the two exact message IDs selected from the database. Keep their original source IDs, contents, and reception times unchanged.
- [ ] **Verify the API and database.** Confirm both request statuses are `identified`, both actions are `skipped / outside-groups`, no no-action sources remain, no failed/uncertain/executing actions were created, and the watched-group configuration is unchanged. PR #24972 was separately read from GitHub and confirmed merged before repair.
- [ ] **Record observed validation results in the verification document.** Include automated test totals and the two-source repair outcome; exclude credentials and private message IDs.

Source commits are left to the user; do not commit automatically.
