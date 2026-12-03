import type {Pool} from "pg";
import type {z} from "zod";
import {createSchema,patchSchema,completionSchema} from "../rules/schema.js";
import {withRequest,OWNER,lockRequirement,requireVersion,conflict,mapRequirement,dateOnly} from "../repositories/transaction.js";
import {scheduleAnalysis} from "../repositories/analyses.js";

type Create=z.infer<typeof createSchema>; type Patch=z.infer<typeof patchSchema>; type Completion=z.infer<typeof completionSchema>;
export async function createRequirement(pool:Pool,data:Create,actor:string,modelEnabled:boolean) {
  return withRequest(pool,data.requestKey,"create",data,async c=>{
    const protection=Object.fromEntries(Object.keys(data.content).map(key=>[key,true]));
    const progress=data.progress??"",blocker=data.blocker??"";
    const sources=Object.fromEntries(Object.keys(data.content).map(key=>[key,{type:"human",actor}]));
    const row=(await c.query(`INSERT INTO requirements(owner_id,content,manual_protected,priority,due_on,progress,blocker,progress_updated_at,field_sources)
      VALUES($1,$2,$3,$4,$5,$6,$7,CASE WHEN $6<>'' OR $7<>'' THEN now() ELSE NULL END,$8) RETURNING *`,
      [OWNER,JSON.stringify(data.content),JSON.stringify(protection),data.priority??null,data.dueOn??null,progress,blocker,JSON.stringify(sources)])).rows[0];
    await c.query(`INSERT INTO requirement_events(owner_id,requirement_id,version,actor_type,actor,kind,changes)
      VALUES($1,$2,1,'human',$3,'created',$4)`,[OWNER,row.id,actor,JSON.stringify({after:mapRequirement(row)})]);
    const analysis=await scheduleAnalysis(c,row,"content",modelEnabled);
    return {requirement:mapRequirement(row),analysis};
  });
}
export async function editRequirement(pool:Pool,id:string,data:Patch,actor:string,modelEnabled:boolean) {
  return withRequest(pool,data.requestKey,`patch:${id}`,data,async c=>{
    const row=await lockRequirement(c,id);requireVersion(row,data.expectedVersion);
    if(row.status==="done" && data.status!==undefined) throw conflict("已完成需求只能通过重新打开修改状态");
    const before=mapRequirement(row),content={...row.content,...(data.content??{})},protectedFields={...row.manual_protected};
    const sources={...row.field_sources};
    for(const key of Object.keys(data.content??{})) {protectedFields[key]=true;sources[key]={type:"human",actor};}
    const progress=data.progress??row.progress,blocker=data.blocker??row.blocker;
    const updated=(await c.query(`UPDATE requirements SET content=$3,manual_protected=$4,status=$5,priority=$6,due_on=$7,
      progress=$8,blocker=$9,field_sources=$11,progress_updated_at=CASE WHEN progress IS DISTINCT FROM $8 OR blocker IS DISTINCT FROM $9
      THEN now() ELSE progress_updated_at END,version=version+1,updated_at=now()
      WHERE owner_id=$1 AND id=$2 AND version=$10 RETURNING *`,[OWNER,id,JSON.stringify(content),JSON.stringify(protectedFields),
      data.status??row.status,data.priority===undefined?row.priority:data.priority,data.dueOn===undefined?dateOnly(row.due_on):data.dueOn,
      progress,blocker,data.expectedVersion,JSON.stringify(sources)])).rows[0];
    if(!updated)throw conflict();
    await c.query(`INSERT INTO requirement_events(owner_id,requirement_id,version,actor_type,actor,kind,changes)
      VALUES($1,$2,$3,'human',$4,'edited',$5)`,[OWNER,id,updated.version,actor,JSON.stringify({before,after:mapRequirement(updated)})]);
    // Manual changes do not automatically invoke the model; the user may request a new analysis.
    void modelEnabled;
    return {requirement:mapRequirement(updated)};
  });
}
export async function changeCompletion(pool:Pool,id:string,command:"complete"|"reopen",data:Completion,actor:string) {
  return withRequest(pool,data.requestKey,`${command}:${id}`,data,async c=>{
    const row=await lockRequirement(c,id);requireVersion(row,data.expectedVersion);
    if(command==="complete" && ["done","cancelled"].includes(row.status)) throw conflict("已完成或已取消的需求不能完成");
    if(command==="reopen" && row.status!=="done") throw conflict("只有已完成需求可以重新打开");
    const updated=(await c.query(`UPDATE requirements SET status=$3,
      completed_at=CASE WHEN $3='done' THEN now() ELSE NULL END,
      completed_by=CASE WHEN $3='done' THEN $4 ELSE NULL END,version=version+1,updated_at=now()
      WHERE owner_id=$1 AND id=$2 AND version=$5 RETURNING *`,[OWNER,id,command==="complete"?"done":"todo",actor,data.expectedVersion])).rows[0];
    if(!updated)throw conflict();
    await c.query(`INSERT INTO requirement_events(owner_id,requirement_id,version,actor_type,actor,kind,changes)
      VALUES($1,$2,$3,'human',$4,$5,$6)`,[OWNER,id,updated.version,actor,command,JSON.stringify({before:mapRequirement(row),after:mapRequirement(updated),note:data.note})]);
    return {requirement:mapRequirement(updated)};
  });
}
