import type {Requirement,RequirementContent,RequirementStatus} from "../../../../../packages/contracts/src/requirements.js";
import type {RequirementMode} from "./RequirementsNavigation.js";

export type Draft={content:RequirementContent;status:RequirementStatus;priority:string;dueOn:string;progress:string;blocker:string};
export const contentKeys:(keyof RequirementContent)[]=["title","background","goal","description","inScope","outOfScope","acceptance","project","tags"];
export const formContentKeys:(keyof RequirementContent)[]=["title","background","goal","description","project","tags"];

export function toDraft(r:Requirement):Draft {
  return {content:structuredClone(r.content),status:r.status,priority:r.priority??"",dueOn:r.dueOn??"",progress:r.progress,blocker:r.blocker};
}

/** Compare against the immutable editing base, never a separately refreshed detail. */
export function buildDraftPatch(base:Requirement,draft:Draft):Record<string,unknown> {
  const content:Record<string,unknown>={};
  for(const key of contentKeys) {
    const next=draft.content[key]??(key==="tags"?[]:""),previous=base.content[key]??(key==="tags"?[]:"");
    if(JSON.stringify(next)!==JSON.stringify(previous))content[key]=next;
  }
  const patch:Record<string,unknown>={expectedVersion:base.version};
  if(Object.keys(content).length)patch.content=content;
  if(draft.status!==base.status)patch.status=draft.status;
  if((draft.priority||null)!==base.priority)patch.priority=draft.priority||null;
  if((draft.dueOn||null)!==base.dueOn)patch.dueOn=draft.dueOn||null;
  if(draft.progress!==base.progress)patch.progress=draft.progress;
  if(draft.blocker!==base.blocker)patch.blocker=draft.blocker;
  return patch;
}

/** Only the form currently visible can contain input that navigation would discard. */
export function hasUnsavedRequirementChanges(mode:RequirementMode,draft:Draft,base:Requirement|undefined,
  material:string,project:string):boolean {
  if(mode==="create") {
    return Object.values(draft.content).some(value=>Array.isArray(value)?value.length>0:typeof value==="string"&&value.length>0)
      ||draft.status!=="todo"||!!draft.priority||!!draft.dueOn||!!draft.progress||!!draft.blocker;
  }
  if(mode==="detail") return !!material||(!!base&&Object.keys(buildDraftPatch(base,draft)).length>1);
  if(mode==="input") return !!material||!!project;
  return false;
}
