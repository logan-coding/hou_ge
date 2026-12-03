import React from "react";
import type {AssistantHealth} from "./assistantHealth.js";
import {assistantNames} from "./assistantNames.js";
import {RequirementsNavigation,type RequirementMode,type RequirementSection} from "./features/requirements/RequirementsNavigation.js";

export type WorkspaceTab="actions"|"statistics"|"reports"|"settings"|"requirements"|"data";
export type AssistantGroup="pr"|"requirements";
export type WorkspaceNavigationProps={
 features:{prApproval:boolean;requirements:boolean};
 prStatus:AssistantHealth;
 requirementsStatus:AssistantHealth;
 tab:WorkspaceTab;
 requirementMode:RequirementMode;
 expanded:Record<AssistantGroup,boolean>;
 onToggle:(group:AssistantGroup)=>void;
 onNavigate:(tab:Exclude<WorkspaceTab,"requirements">)=>void;
 onRequirementNavigate:(section:RequirementSection)=>void;
};

const prItems:readonly {tab:Exclude<WorkspaceTab,"requirements"|"data">;label:string;fullLabel:string}[]=[
 {tab:"actions",label:"记录",fullLabel:"PR 工作记录"},
 {tab:"statistics",label:"统计",fullLabel:"PR 创建者统计"},
 {tab:"reports",label:"报告",fullLabel:"PR 周期报告"},
 {tab:"settings",label:"设置",fullLabel:"PR 运行设置"}
];

function AssistantHeading({id,name,status,active,expanded,onToggle}:{
 id:string;name:string;status:AssistantHealth;active:boolean;expanded:boolean;onToggle:()=>void;
}) {
 return <button type="button" className="nav-group-toggle" aria-controls={id} aria-expanded={expanded}
  disabled={active} title={active?"当前助理保持展开":expanded?"收起菜单":"展开菜单"} onClick={onToggle}>
  <span className="nav-group-name"><span className={`dot ${status.healthy?"online":"error"}`} aria-hidden="true"
   title={status.label}/>
   {name}<span className="sr-only">，后台{status.label}</span></span>
  <span className="nav-chevron" aria-hidden="true">{expanded?"⌄":"›"}</span>
 </button>;
}

export function WorkspaceNavigation({features,prStatus,requirementsStatus,tab,requirementMode,expanded,
 onToggle,onNavigate,onRequirementNavigate}:WorkspaceNavigationProps) {
 const prActive=tab!=="requirements"&&tab!=="data";
 const requirementsActive=tab==="requirements";
 const prOpen=expanded.pr||prActive;
 const requirementsOpen=expanded.requirements||requirementsActive;
 return <nav className="workspace-nav" aria-label="主导航">
  {features.prApproval&&<section className="nav-group">
   <AssistantHeading id="pr-navigation" name={assistantNames.pr} status={prStatus} active={prActive}
    expanded={prOpen} onToggle={()=>onToggle("pr")}/>
   <div id="pr-navigation" className="nav-items" hidden={!prOpen}>
    {prOpen&&prItems.map(item=><button type="button" key={item.tab} className={`${tab===item.tab?"selected":""} nav-child`}
     aria-label={item.fullLabel} title={item.fullLabel} aria-current={tab===item.tab?"page":undefined}
     onClick={()=>onNavigate(item.tab)}>{item.label}</button>)}
   </div>
  </section>}
  {features.requirements&&<section className="nav-group">
   <AssistantHeading id="requirements-navigation" name={assistantNames.requirements} status={requirementsStatus}
    active={requirementsActive} expanded={requirementsOpen} onToggle={()=>onToggle("requirements")}/>
   <div id="requirements-navigation" className="nav-items" hidden={!requirementsOpen}>
    {requirementsOpen&&<RequirementsNavigation mode={requirementMode} active={requirementsActive}
     onNavigate={onRequirementNavigate}/>}
   </div>
  </section>}
  {features.prApproval&&<section className="nav-system">
   <div className="nav-system-heading">系统</div>
   <button type="button" className={`${tab==="data"?"selected":""} nav-system-item`}
    aria-label="数据清理：PR 历史、报告、通知及任务" title="数据清理：PR 历史、报告、通知及任务"
    aria-current={tab==="data"?"page":undefined} onClick={()=>onNavigate("data")}>数据清理</button>
  </section>}
 </nav>;
}
