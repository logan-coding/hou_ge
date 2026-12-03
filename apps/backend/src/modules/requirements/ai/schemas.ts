import {z} from "zod";
import {contentSchema,id} from "../rules/schema.js";

const evidence=z.string().min(1).max(2000);
const basis=z.enum(["explicit","summary"]).default("summary");
const stringField=z.object({value:z.string().max(6000),evidence,basis}).strict();
const titleField=z.object({value:z.string().trim().min(1).max(300),evidence,basis}).strict();
const projectField=z.object({value:z.string().trim().max(120),evidence,basis}).strict();
const tagsField=z.object({value:z.array(z.string().trim().min(1).max(60)).max(20),evidence,basis}).strict();
export const modelFields=z.object({title:titleField.optional(),background:stringField.optional(),goal:stringField.optional(),
  description:stringField.optional(),inScope:stringField.optional(),outOfScope:stringField.optional(),
  acceptance:stringField.optional(),project:projectField.optional(),tags:tagsField.optional()}).strict();
export const organizeSchema=z.object({items:z.array(z.object({
  fragmentId:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),evidence,
  intent:z.enum(["new","existing","ambiguous","insufficient"]),
  targetId:id.nullable(),candidateIds:z.array(id).max(20),fields:modelFields,
  suggestions:z.array(z.object({field:z.enum(["title","background","goal","description","inScope","outOfScope","acceptance","project","tags"]),
    value:z.union([z.string().max(6000),z.array(z.string().max(60)).max(20)]),reason:z.string().max(1000)}).strict()).max(20)
}).strict()).min(1).max(10)}).strict();
export type Organized=z.infer<typeof organizeSchema>;
export function verifyOrganized(value:unknown,inputText:string,candidates:{id:string}[]) {
  const result=organizeSchema.parse(value),ids=new Set(candidates.map(c=>c.id)),fragments=new Set<string>();
  for(const item of result.items) {
    if(fragments.has(item.fragmentId))throw new Error("Duplicate fragment identifier");fragments.add(item.fragmentId);
    if(!inputText.includes(item.evidence))throw new Error("Evidence is not in source material");
    for(const field of Object.values(item.fields))if(field) {
      if(!item.evidence.includes(field.evidence))throw new Error("Field evidence is not in its source fragment");
      if(field.basis==="explicit" && (Array.isArray(field.value)?field.value.some(v=>!field.evidence.includes(v)):!field.evidence.includes(field.value)))
        throw new Error("Explicit content must appear verbatim in its evidence");
    }
    for(const candidate of [...item.candidateIds,...(item.targetId?[item.targetId]:[])])if(!ids.has(candidate))throw new Error("Candidate is outside the permitted scope");
    // Validate types once more against the business content contract.
    contentSchema.parse(Object.fromEntries(Object.entries(item.fields).map(([key,field])=>[key,field!.value])));
  }
  return result;
}
const citation=z.object({source:z.enum(["requirement","input","event"]),id:z.string().min(1).max(100),quote:evidence}).strict();
export const analysisSchema=z.object({summary:z.string().max(4000),
  findings:z.array(z.object({type:z.enum(["fact","inference","suggestion"]),text:z.string().min(1).max(2000),
    citations:z.array(citation).min(1).max(10)}).strict()).min(1).max(30),
  gaps:z.array(z.string().max(1000)).max(20)}).strict();
export type Analysis=z.infer<typeof analysisSchema>;
export function verifyAnalysis(value:unknown,snapshot:any) {
  const result=analysisSchema.parse(value);
  const lookup=new Map<string,string>();
  lookup.set(`requirement:${snapshot.requirement.id}`,JSON.stringify({requirement:snapshot.requirement,facts:snapshot.facts}));
  for(const source of snapshot.sources)lookup.set(`input:${source.id}`,source.text);
  for(const event of snapshot.events)lookup.set(`event:${event.id}`,JSON.stringify(event.changes));
  for(const finding of result.findings)for(const reference of finding.citations) {
    const original=lookup.get(`${reference.source}:${reference.id}`);
    if(!original || !original.includes(reference.quote))throw new Error("Analysis citation is not in the snapshot");
  }
  return result;
}
