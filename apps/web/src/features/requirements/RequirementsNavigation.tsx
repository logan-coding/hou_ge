import React from "react";

export type RequirementSection="list"|"create"|"input";
export type RequirementMode=RequirementSection|"detail";

const sections:readonly {id:RequirementSection;label:string;fullLabel:string}[]=[
 {id:"list",label:"清单",fullLabel:"需求清单"},
 {id:"create",label:"新增",fullLabel:"人工新增需求"},
 {id:"input",label:"材料",fullLabel:"录入需求材料"}
];

export function RequirementsNavigation({mode,active,onNavigate}:{mode:RequirementMode;active:boolean;onNavigate:(section:RequirementSection)=>void}) {
 const current=mode==="detail"?"list":mode;
 return <>{sections.map(({id,label,fullLabel})=>{
  const selected=active&&current===id;
  return <button type="button" key={id} className={`${selected?"selected":""} nav-child`}
   aria-label={fullLabel} title={fullLabel} aria-current={selected?"page":undefined}
   onClick={()=>onNavigate(id)}>{label}</button>;
 })}</>;
}
