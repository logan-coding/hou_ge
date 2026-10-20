import {test} from "node:test";
import assert from "node:assert/strict";
import {pollFailed,pollSucceeded,restorePollState,type PollHealth} from "../src/runtime/jobs/poll-health.js";

test("poll success records recovery without discarding failure history",()=>{
  const initial:PollHealth={status:"starting",consecutiveFailures:0};
  const failed=pollFailed(initial,"DNS unavailable","2026-10-19T12:00:00Z");
  assert.equal(failed.status,"error");
  assert.equal(failed.consecutiveFailures,1);
  assert.equal(failed.lastErrorAt,"2026-10-19T12:00:00Z");
  const again=pollFailed(failed,"Still unavailable","2026-10-19T12:00:30Z");
  assert.equal(again.consecutiveFailures,2);
  const recovered=pollSucceeded(again,"2026-10-19T12:01:00Z");
  assert.equal(recovered.status,"healthy");
  assert.equal(recovered.consecutiveFailures,0);
  assert.equal(recovered.lastError,"Still unavailable");
  assert.equal(recovered.lastErrorAt,"2026-10-19T12:00:30Z");
  assert.equal(recovered.recoveredAt,"2026-10-19T12:01:00Z");
  assert.equal(recovered.lastSuccessAt,"2026-10-19T12:01:00Z");
  const next=pollSucceeded(recovered,"2026-10-19T12:01:30Z");
  assert.equal(next.recoveredAt,recovered.recoveredAt);
  assert.equal(next.lastSuccessAt,"2026-10-19T12:01:30Z");
  assert.equal(initial.status,"starting");
});
test("first healthy poll is not shown as a recovery; persisted failure recovers after restart",()=>{
  const initial:PollHealth={status:"starting",consecutiveFailures:0};
  assert.equal(pollSucceeded(initial,"2026-10-19T12:00:00Z").recoveredAt,undefined);
  const failed=pollFailed(initial,"DNS unavailable","2026-10-19T12:00:00Z");
  const restarted:PollHealth={...failed,status:"starting"};
  assert.equal(pollSucceeded(restarted,"2026-10-19T12:01:00Z").recoveredAt,"2026-10-19T12:01:00Z");
});
test("restart preserves background errors while migrating the old search warning without inventing a timestamp",()=>{
  const oldError='CLI exit=4: API call failed: Post "https://open.feishu.cn/open-apis/im/v1/messages/search?page_size=30": no such host';
  const restored=restorePollState({lastError:oldError});
  assert.equal(restored.lastError,undefined);
  assert.equal(restored.feishu.lastError,oldError);
  assert.equal(restored.feishu.lastErrorAt,undefined);
  assert.equal(pollSucceeded(restored.feishu,"2026-10-19T12:01:00Z").recoveredAt,"2026-10-19T12:01:00Z");
  for(const lastError of ["GitHub HTTP 404","CLI exit=4: Post https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id"]){
    const state=restorePollState({lastError});
    assert.equal(state.lastError,lastError);
    assert.equal(state.feishu.consecutiveFailures,0);
  }
  const persisted=restorePollState({feishu:pollFailed(restored.feishu,"DNS unavailable"),lastError:"PR failed"});
  assert.equal(persisted.lastError,"PR failed");
  assert.equal(persisted.feishu.status,"starting");
  assert.equal(pollSucceeded(persisted.feishu).lastError,"DNS unavailable");
});
