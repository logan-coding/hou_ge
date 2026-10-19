import {test} from "node:test";
import assert from "node:assert/strict";
import {DateTime} from "luxon";
import {periodRange} from "../src/services/reports/generate.js";
test("previous month handles year boundary and Shanghai timezone",() => {
  const range=periodRange("monthly",DateTime.fromISO("2027-01-01T08:00:00+08:00",{setZone:true}),true);
  assert.equal(range.start,"2026-11-30T16:00:00.000Z");
  assert.equal(range.end,"2026-12-31T16:00:00.000Z");
});
test("previous week starts Monday and ends next Monday",() => {
  const range=periodRange("weekly",DateTime.fromISO("2026-10-19T08:00:00+08:00",{setZone:true}),true);
  assert.equal(range.start,"2026-10-11T16:00:00.000Z");
  assert.equal(range.end,"2026-10-18T16:00:00.000Z");
});
