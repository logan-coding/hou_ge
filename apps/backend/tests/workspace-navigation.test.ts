import {test} from "node:test";
import assert from "node:assert/strict";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {WorkspaceNavigation,type WorkspaceNavigationProps} from "../../web/src/WorkspaceNavigation.js";

const base:WorkspaceNavigationProps={
 features:{prApproval:true,requirements:true},prStatus:{healthy:true,label:"运行中"},requirementsStatus:{healthy:false,label:"未连接"},
 tab:"requirements",requirementMode:"detail",expanded:{pr:false,requirements:false},
 onToggle:()=>{},onNavigate:()=>{},onRequirementNavigate:()=>{}
};
const render=(props:Partial<WorkspaceNavigationProps>={})=>renderToStaticMarkup(React.createElement(WorkspaceNavigation,{...base,...props}));

test("workspace navigation shows concise labels and keeps the active group expanded",()=>{
 const html=render();
 assert.match(html,/PR 助理/);assert.match(html,/需求助理/);
 assert.match(html,/aria-controls="pr-navigation"[^>]*aria-expanded="false"/);
 assert.match(html,/aria-controls="requirements-navigation"[^>]*aria-expanded="true"/);
 assert.match(html,/>清单<\/button>/);assert.match(html,/>新增<\/button>/);assert.match(html,/>材料<\/button>/);
 assert.match(html,/aria-current="page"[^>]*>清单<\/button>/);
 assert.doesNotMatch(html,/>记录<\/button>/);
 assert.match(html,/>数据清理<\/button>/);
});

test("feature flags hide disabled assistants and PR-only system tools",()=>{
 const html=render({features:{prApproval:false,requirements:true}});
 assert.doesNotMatch(html,/PR 助理|数据清理/);
 assert.match(html,/需求助理/);
 const prOnly=render({features:{prApproval:true,requirements:false},tab:"reports",expanded:{pr:false,requirements:true}});
 assert.doesNotMatch(prOnly,/需求助理|>清单<\/button>/);
 for(const label of ["记录","统计","报告","设置","数据清理"])assert.ok(prOnly.includes(`>${label}</button>`),label);
 assert.match(prOnly,/aria-current="page"[^>]*>报告<\/button>/);
});

test("assistant navigation dots expose health with accessible status text",()=>{
 const html=render();
 assert.match(html,/class="dot online"[^>]*title="运行中"/);
 assert.match(html,/class="dot error"[^>]*title="未连接"/);
 assert.match(html,/后台运行中/);assert.match(html,/后台未连接/);
});
