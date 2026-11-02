import {test} from "node:test";
import assert from "node:assert/strict";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {Reports} from "../../web/src/Reports.js";

test("report table shows stored counts and keeps missing values distinct from zero",()=>{
  const html=renderToStaticMarkup(createElement(Reports,{
    reports:[{id:"1",kind:"daily",start_at:"2026-10-29T16:00:00Z",end_at:"2026-10-30T16:00:00Z",
      content:"报告事实",facts:{requestMessages:0,uniquePrs:3}}],
    busy:false,act:async()=>{}
  }));
  assert.match(html,/<table/);
  assert.match(html,/>日报</);
  assert.match(html,/>0</);
  assert.match(html,/>3</);
  assert.match(html,/>—</);
  assert.match(html,/最近 50 份/);
  assert.doesNotMatch(html,/报告事实/);
});
