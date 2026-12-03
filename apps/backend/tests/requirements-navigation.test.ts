import {test} from "node:test";
import assert from "node:assert/strict";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {RequirementsNavigation,type RequirementMode,type RequirementSection} from "../../web/src/features/requirements/RequirementsNavigation.js";
import {RequirementsWorkspace} from "../../web/src/features/requirements/RequirementsWorkspace.js";

test("requirements sidebar provides three sections and marks the active one",()=>{
 for(const [mode,label] of [["list","清单"],["create","新增"],["input","材料"],["detail","清单"]] as const) {
  const html=renderToStaticMarkup(React.createElement(RequirementsNavigation,{mode,active:true,onNavigate:()=>{}}));
  assert.equal((html.match(/<button /g)??[]).length,3);
  assert.match(html,new RegExp(`<button[^>]*aria-current="page"[^>]*>${label}</button>`));
  assert.equal((html.match(/aria-current="page"/g)??[]).length,1);
 }
 const html=renderToStaticMarkup(React.createElement(RequirementsNavigation,{mode:"list",active:false,onNavigate:()=>{}}));
 assert.doesNotMatch(html,/aria-current="page"|class="selected/);
});

test("each requirements sidebar item invokes the matching navigation command",()=>{
 const selected:RequirementSection[]=[];
 const element=RequirementsNavigation({mode:"list",active:true,onNavigate:section=>selected.push(section)}) as React.ReactElement<{children:React.ReactNode}>;
 const buttons=React.Children.toArray(element.props.children) as React.ReactElement<{onClick:()=>void}>[];
 buttons.forEach(button=>button.props.onClick());
 assert.deepEqual(selected,["list","create","input"]);
});

test("requirements content follows the selected section without an in-page navigation bar",()=>{
 for(const [mode,content] of [["list","搜索需求"],["create","人工新增需求"],["input","录入需求材料"]] as [RequirementMode,string][]) {
  const html=renderToStaticMarkup(React.createElement(RequirementsWorkspace,{
   token:"test",modelEnabled:false,worker:false,mode,onModeChange:()=>{}
  }));
  assert.ok(html.includes(content),`${mode} should show ${content}`);
  assert.ok(!html.includes("req-nav"),"navigation should be in the sidebar only");
 }
});
