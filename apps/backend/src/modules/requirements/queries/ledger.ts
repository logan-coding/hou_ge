import {z} from "zod";
import type {Pool} from "pg";
import {OWNER,mapRequirement,notFound} from "../repositories/transaction.js";
import {localToday} from "../repositories/analyses.js";
import {id,uuid} from "../rules/schema.js";
import {cursorPageSchema,decodeCursor,cursorPage,cursorTime} from "./pagination.js";

export const listSchema=z.object({q:z.string().trim().max(200).default(""),
  status:z.enum(["","clarify","todo","doing","done","cancelled"]).default(""),
  project:z.string().trim().max(120).default(""),tag:z.string().trim().max(60).default(""),
  priority:z.enum(["","low","medium","high","urgent"]).default(""),
  page:z.coerce.number().int().min(1).max(100000).default(1),
  limit:z.coerce.number().int().min(1).max(100).default(25)}).strict();
export async function listRequirements(pool:Pool,query:z.infer<typeof listSchema>) {
  const values:unknown[]=[OWNER]; const conditions=["owner_id=$1"];
  const add=(v:unknown)=>{values.push(v);return `$${values.length}`;};
  if(query.status)conditions.push(`status=${add(query.status)}`);
  if(query.priority)conditions.push(`priority=${add(query.priority)}`);
  if(query.project)conditions.push(`content->>'project'=${add(query.project)}`);
  if(query.tag)conditions.push(`(content->'tags') ? ${add(query.tag)}`);
  if(query.q) {const term=add(`%${query.q.replace(/[\\%_]/g,"\\$&")}%`); conditions.push(`(content::text ILIKE ${term} OR id::text=${add(query.q)})`);}
  const where=conditions.join(" AND ");
  const total=(await pool.query(`SELECT count(*)::int AS n FROM requirements WHERE ${where}`,values)).rows[0].n;
  const rows=(await pool.query(`SELECT * FROM requirements WHERE ${where} ORDER BY updated_at DESC,id DESC LIMIT $${values.length+1} OFFSET $${values.length+2}`,
    [...values,query.limit,(query.page-1)*query.limit])).rows;
  return {items:rows.map(mapRequirement),total,page:query.page,limit:query.limit};
}
export async function getRequirement(pool:Pool,id:string) {
  const row=(await pool.query("SELECT * FROM requirements WHERE owner_id=$1 AND id=$2",[OWNER,id])).rows[0];
  if(!row)throw notFound();
  const [sources,events,proposals,analyses,runs]=await Promise.all([
    pool.query(`SELECT DISTINCT i.id,i.text,i.project,i.created_at FROM requirement_inputs i JOIN requirement_input_links l
      ON l.owner_id=i.owner_id AND l.input_id=i.id WHERE l.owner_id=$1 AND l.requirement_id=$2 ORDER BY i.created_at DESC LIMIT 100`,[OWNER,id]),
    pool.query(`SELECT id::text,version,actor_type,actor,kind,changes,created_at FROM requirement_events
      WHERE owner_id=$1 AND requirement_id=$2 ORDER BY id DESC LIMIT 100`,[OWNER,id]),
    pool.query(`SELECT id,kind,data,state,base_version,created_at FROM requirement_update_proposals
      WHERE owner_id=$1 AND requirement_id=$2 AND state='pending' ORDER BY created_at DESC,id DESC LIMIT 100`,[OWNER,id]),
    pool.query(`SELECT a.id,a.run_id,a.kind,a.requirement_version,a.as_of::text AS as_of,a.snapshot->'facts' AS facts,a.result,a.created_at,r.sequence
      FROM requirement_analyses a JOIN requirement_ai_runs r ON r.id=a.run_id
      WHERE a.owner_id=$1 AND a.requirement_id=$2 ORDER BY r.sequence DESC LIMIT 100`,[OWNER,id]),
    pool.query(`SELECT id,kind,status,error,created_at,sequence FROM requirement_ai_runs
      WHERE owner_id=$1 AND requirement_id=$2 ORDER BY sequence DESC LIMIT 100`,[OWNER,id])
  ]);
  const latest=new Map<string,number>();
  for(const run of runs.rows)if(!latest.has(run.kind))latest.set(run.kind,Number(run.sequence));
  const today=localToday();
  return {requirement:mapRequirement(row),sources:sources.rows,events:events.rows,proposals:proposals.rows,
    analyses:analyses.rows.map(a=>({id:a.id,runId:a.run_id,kind:a.kind,requirementVersion:a.requirement_version,
      asOf:a.as_of,facts:a.facts,result:a.result,createdAt:a.created_at,
      stale:a.requirement_version!==row.version || (a.kind==='progress' && a.as_of!==today)
        || Number(a.sequence)!==latest.get(a.kind)})),
    runs:runs.rows.map(r=>({id:r.id,kind:r.kind,status:r.status,error:r.error,createdAt:r.created_at}))};
}
export async function getInput(pool:Pool,id:string) {
  const input=(await pool.query("SELECT id,text,project,target_id::text,created_at FROM requirement_inputs WHERE owner_id=$1 AND id=$2",[OWNER,id])).rows[0];
  if(!input)throw notFound();
  const [runs,links,proposals]=await Promise.all([
    pool.query(`SELECT id,kind,status,error,result,created_at,updated_at FROM requirement_ai_runs
      WHERE owner_id=$1 AND input_id=$2 ORDER BY sequence DESC LIMIT 30`,[OWNER,id]),
    pool.query(`SELECT l.fragment_id,l.requirement_id::text,l.evidence,r.content->>'title' AS title
      FROM requirement_input_links l JOIN requirements r ON r.owner_id=l.owner_id AND r.id=l.requirement_id
      WHERE l.owner_id=$1 AND l.input_id=$2 ORDER BY l.created_at`,[OWNER,id]),
    pool.query(`SELECT id,kind,requirement_id::text,base_version,data,state,resolution,created_at FROM requirement_update_proposals
      WHERE owner_id=$1 AND input_id=$2 AND state='pending' ORDER BY created_at DESC,id DESC LIMIT 100`,[OWNER,id])
  ]);
  return {input,runs:runs.rows,links:links.rows,proposals:proposals.rows};
}
export async function getRun(pool:Pool,id:string) {
  const row=(await pool.query(`SELECT id,kind,status,error,attempt,created_at,updated_at FROM requirement_ai_runs WHERE owner_id=$1 AND id=$2`,[OWNER,id])).rows[0];
  if(!row)throw notFound();return row;
}

export const inputListSchema=cursorPageSchema.extend({q:z.string().trim().max(200).default(""),
  status:z.enum(["","queued","running","succeeded","failed","waiting_configuration"]).default("")}).strict();
export async function listInputs(pool:Pool,query:z.infer<typeof inputListSchema>) {
  const cursor=decodeCursor(query.cursor);
  const rows=(await pool.query(`SELECT i.id,i.project,i.target_id::text,i.created_at,latest.status,
    left(i.text,160) AS preview,${cursorTime("i.created_at")} AS cursor_time
    FROM requirement_inputs i LEFT JOIN LATERAL
      (SELECT r.status FROM requirement_ai_runs r WHERE r.owner_id=i.owner_id AND r.input_id=i.id ORDER BY r.sequence DESC LIMIT 1) latest ON true
    WHERE i.owner_id=$1 AND ($2='' OR i.text ILIKE $2) AND ($3='' OR latest.status=$3)
      AND ($4::timestamptz IS NULL OR (i.created_at,i.id)<($4::timestamptz,$5::uuid))
    ORDER BY i.created_at DESC,i.id DESC LIMIT $6`,
    [OWNER,query.q?`%${query.q.replace(/[\\%_]/g,"\\$&")}%`:"",query.status,cursor?.time??null,cursor?.id??null,query.limit+1])).rows;
  return cursorPage(rows,query.limit);
}
export const proposalListSchema=cursorPageSchema.extend({inputId:uuid.optional(),requirementId:id.optional(),
  state:z.enum(["pending","accepted","rejected",""]).default("pending")}).strict()
  .refine(v=>!!v.inputId!==!!v.requirementId,"Specify one proposal scope");
export async function listProposals(pool:Pool,query:z.infer<typeof proposalListSchema>) {
  const cursor=decodeCursor(query.cursor),scope=query.inputId?"input_id":"requirement_id",scopeId=query.inputId??query.requirementId;
  const rows=(await pool.query(`SELECT p.id,p.kind,p.requirement_id::text,p.base_version,p.data,p.state,p.resolution,p.created_at,
    r.content AS current_content,${cursorTime("p.created_at")} AS cursor_time FROM requirement_update_proposals p
    LEFT JOIN requirements r ON r.owner_id=p.owner_id AND r.id=p.requirement_id
    WHERE p.owner_id=$1 AND p.${scope}=$2 AND ($3='' OR p.state=$3)
      AND ($4::timestamptz IS NULL OR (p.created_at,p.id)<($4::timestamptz,$5::uuid))
    ORDER BY p.created_at DESC,p.id DESC LIMIT $6`,
    [OWNER,scopeId,query.state,cursor?.time??null,cursor?.id??null,query.limit+1])).rows;
  return cursorPage(rows,query.limit);
}
