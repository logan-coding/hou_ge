import { z } from "zod";

const text = z.string().max(6000);
export const contentSchema = z.object({
  title:z.string().trim().min(1).max(300).optional(),
  background:text.optional(), goal:text.optional(), description:text.optional(),
  inScope:text.optional(), outOfScope:text.optional(), acceptance:text.optional(),
  project:z.string().trim().max(120).optional(), tags:z.array(z.string().trim().min(1).max(60)).max(20).optional()
}).strict();
export type Content = z.infer<typeof contentSchema>;
export const contentKeys = Object.keys(contentSchema.shape) as (keyof Content)[];
export const requestKey = z.string().min(8).max(120).regex(/^[a-zA-Z0-9._:-]+$/);
export const version = z.number().int().positive().safe();
export const id = z.string().regex(/^[1-9][0-9]{0,18}$/).refine(value=>/^[1-9][0-9]{0,18}$/.test(value) && BigInt(value)<=9223372036854775807n,"Invalid identifier");
export const uuid = z.uuid();
export const priority = z.enum(["low","medium","high","urgent"]).nullable();
export const manualStatus = z.enum(["clarify","todo","doing","cancelled"]);
export const createSchema = z.object({
  requestKey,content:contentSchema.refine(value=>!!value.title,"Title is required"),
  priority:priority.optional(),dueOn:z.iso.date().nullable().optional(),
  progress:z.string().max(6000).optional(),blocker:z.string().max(6000).optional()
}).strict();
export const patchSchema = z.object({
  requestKey,expectedVersion:version,content:contentSchema.optional(),status:manualStatus.optional(),
  priority:priority.optional(),dueOn:z.iso.date().nullable().optional(),
  progress:z.string().max(6000).optional(),blocker:z.string().max(6000).optional()
}).strict().refine(v=>v.content !== undefined || v.status !== undefined || v.priority !== undefined ||
  v.dueOn !== undefined || v.progress !== undefined || v.blocker !== undefined,"No changes supplied");
export const completionSchema=z.object({requestKey,expectedVersion:version,note:z.string().max(2000).default("")}).strict();
export const inputSchema=z.object({requestKey,text:z.string().min(1).refine(value=>Array.from(value).length<=20000,"Text exceeds limit").refine(value=>value.trim().length>0,"Text is required"),
  project:z.string().trim().min(1).max(120).optional(),targetId:id.optional()}).strict();
export const analysisRequestSchema=z.object({requestKey,expectedVersion:version,kind:z.enum(["content","progress"])}).strict();
export const retrySchema=z.object({requestKey}).strict();
export const resolveSchema=z.object({requestKey,action:z.enum(["accept","reject","link","create"]),
  expectedVersion:version.optional(),targetId:id.optional(),title:z.string().trim().min(1).max(300).optional()}).strict();
