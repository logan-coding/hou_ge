import {test} from "node:test";
import assert from "node:assert/strict";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {FeishuHealth} from "../../web/src/FeishuHealth.js";
import type {PollHealth} from "@hou-ge/contracts";

test("Feishu health renders current failures as alerts and recovery as history",()=>{
  const failed:PollHealth={status:"error",consecutiveFailures:2,lastError:"DNS <unavailable>",
    lastErrorAt:"2026-10-19T12:00:00Z",lastSuccessAt:"2026-10-19T11:59:00Z"};
  const alert=renderToStaticMarkup(createElement(FeishuHealth,{health:failed}));
  assert.match(alert,/role="alert"/);assert.match(alert,/飞书读取失败/);
  assert.match(alert,/DNS &lt;unavailable&gt;/);assert.match(alert,/连续 2 轮/);
  const recovered=renderToStaticMarkup(createElement(FeishuHealth,{
    health:{...failed,status:"healthy",consecutiveFailures:0,recoveredAt:"2026-10-19T12:01:00Z"}
  }));
  assert.match(recovered,/飞书读取已恢复/);
  assert.match(recovered,/查看历史异常/);assert.match(recovered,/20:01:00/);
  assert.doesNotMatch(recovered,/role="alert"/);
});
test("Feishu health handles initial and legacy worker status",()=>{
  assert.equal(renderToStaticMarkup(createElement(FeishuHealth,{})),"");
  assert.match(renderToStaticMarkup(createElement(FeishuHealth,{
    health:{status:"starting",consecutiveFailures:0}
  })),/等待首次完整轮询/);
  assert.match(renderToStaticMarkup(createElement(FeishuHealth,{
    health:{status:"healthy",consecutiveFailures:0,lastSuccessAt:"2026-10-19T12:00:00Z"}
  })),/飞书读取正常/);
});
