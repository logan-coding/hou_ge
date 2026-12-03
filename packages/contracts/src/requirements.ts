export type RequirementStatus = "clarify" | "todo" | "doing" | "done" | "cancelled";
export type RequirementPriority = "low" | "medium" | "high" | "urgent";
export type RequirementContent = {
  title?:string; background?:string; goal?:string; description?:string;
  inScope?:string; outOfScope?:string; acceptance?:string; project?:string; tags?:string[];
};
export type Requirement = {
  id:string; content:RequirementContent; manualProtected:Record<string,boolean>; fieldSources:Record<string,{type:"human"|"input";actor?:string;inputId?:string;runId?:string;evidence?:string;basis?:"explicit"|"summary"}>;
  status:RequirementStatus; priority:RequirementPriority|null; dueOn:string|null;
  progress:string; blocker:string; progressUpdatedAt:string|null;
  completedAt:string|null; completedBy:string|null; version:number; createdAt:string; updatedAt:string;
};
export type RequirementAnalysisKind = "content" | "progress";
export type RequirementRunStatus = "queued" | "running" | "succeeded" | "failed" | "waiting_configuration";
