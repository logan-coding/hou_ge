import {z} from "zod";
import type {Pool} from "pg";
import {OWNER,notFound} from "../repositories/transaction.js";
import {localToday} from "../repositories/analyses.js";
import {cursorPageSchema,decodeCursor,cursorPage,cursorTime} from "./pagination.js";

export const historySchema=cursorPageSchema.extend({kind:z.enum(["sources","events","analyses","runs"])}).strict();
export async function requirementHistory(pool:Pool,id:string,query:z.infer<typeof historySchema>) {
  const requirement=(await pool.query("SELECT version FROM requirements WHERE owner_id=$1 AND id=$2",[OWNER,id])).rows[0];
  if(!requirement)throw notFound();
  const cursor=decodeCursor(query.cursor,query.kind==="events"?"bigint":"uuid");
  const columns={
    sources:`i.id,i.text,i.project,i.created_at,${cursorTime("i.created_at")} AS cursor_time`,
    events:`e.id::text,e.version,e.actor_type,e.actor,e.kind,e.changes,e.created_at,${cursorTime("e.created_at")} AS cursor_time`,
    analyses:`a.id,a.run_id,a.kind,a.requirement_version,a.as_of::text AS as_of,a.snapshot->'facts' AS facts,a.result,a.created_at,
      r.sequence,(SELECT max(x.sequence) FROM requirement_ai_runs x WHERE x.owner_id=a.owner_id
        AND x.requirement_id=a.requirement_id AND x.kind=a.kind) AS latest_sequence,${cursorTime("a.created_at")} AS cursor_time`,
    runs:`r.id,r.kind,r.status,r.error,r.created_at,${cursorTime("r.created_at")} AS cursor_time`
  };
  const from={
    sources:`requirement_inputs i WHERE i.owner_id=$1 AND EXISTS(SELECT 1 FROM requirement_input_links l
      WHERE l.owner_id=i.owner_id AND l.input_id=i.id AND l.requirement_id=$2)`,
    events:`requirement_events e WHERE e.owner_id=$1 AND e.requirement_id=$2`,
    analyses:`requirement_analyses a JOIN requirement_ai_runs r ON r.id=a.run_id WHERE a.owner_id=$1 AND a.requirement_id=$2`,
    runs:`requirement_ai_runs r WHERE r.owner_id=$1 AND r.requirement_id=$2`
  };
  const alias={sources:"i",events:"e",analyses:"a",runs:"r"}[query.kind];
  const cast=query.kind==="events"?"bigint":"uuid";
  const rows=(await pool.query(`SELECT ${columns[query.kind]} FROM ${from[query.kind]}
    AND ($3::timestamptz IS NULL OR (${alias}.created_at,${alias}.id)<($3::timestamptz,$4::${cast}))
    ORDER BY ${alias}.created_at DESC,${alias}.id DESC LIMIT $5`,
    [OWNER,id,cursor?.time??null,cursor?.id??null,query.limit+1])).rows;
  const page=cursorPage(rows,query.limit);
  if(query.kind!=="analyses")return page;
  return {...page,items:page.items.map((a:any)=>({id:a.id,runId:a.run_id,kind:a.kind,requirementVersion:a.requirement_version,
    asOf:a.as_of,facts:a.facts,result:a.result,createdAt:a.created_at,
    stale:a.requirement_version!==requirement.version || (a.kind==="progress"&&a.as_of!==localToday())
      || String(a.sequence)!==String(a.latest_sequence)}))};
}
