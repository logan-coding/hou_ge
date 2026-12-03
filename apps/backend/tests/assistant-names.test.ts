import {test} from "node:test";
import assert from "node:assert/strict";
import {assistantNames} from "../../web/src/assistantNames.js";

test("assistant display names are consistent and concise",()=>{
  assert.deepEqual(assistantNames,{pr:"PR 助理",requirements:"需求助理"});
});
