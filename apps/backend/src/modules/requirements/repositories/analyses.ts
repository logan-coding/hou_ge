import {randomUUID} from "node:crypto";
import {DateTime} from "luxon";
import type {PoolClient} from "pg";
import {OWNER,mapRequirement,dateOnly} from "./transaction.js";

export function localToday(now=new Date()) {return DateTime.fromJSDate(now,{zone:"Asia/Shanghai"}).toISODate()!;}
export function progressFacts(row:any,asOf=localToday()) {
  const dueOn=dateOnly(row.due_on);
  return {status:row.status,progress:row.progress,blocker:row.blocker,progressUpdatedAt:row.progress_updated_at,
    dueOn,asOf,overdue:!!dueOn && !["done","cancelled"].includes(row.status) && dueOn<asOf,
    dueUnknown:!dueOn,progressMissing:!row.progress};
}
/** Snapshot is immutable; omissions are explicit rather than pretending all history was provided. */
export async function scheduleAnalysis(c:PoolClient,row:any,kind:"content"|"progress",enabled:boolean) {
  const id=randomUUID(),asOf=localToday();
  const sources=kind==="content"?(await c.query(`SELECT i.id::text,i.text FROM requirement_inputs i
    WHERE i.owner_id=$1 AND EXISTS(SELECT 1 FROM requirement_input_links l WHERE l.owner_id=i.owner_id
      AND l.input_id=i.id AND l.requirement_id=$2) ORDER BY i.created_at DESC LIMIT 11`,[OWNER,row.id])).rows:[];
  const events=(await c.query(`SELECT id::text,kind,changes FROM requirement_events
    WHERE owner_id=$1 AND requirement_id=$2 AND actor_type='human' ORDER BY id DESC LIMIT 21`,[OWNER,row.id])).rows;
  const progressFields=["status","dueOn","progress","blocker","progressUpdatedAt"] as const;
  const progressEvents=events.slice(0,20).map(event=>{
    const before=event.changes?.before??{},after=event.changes?.after??{};
    const select=(record:Record<string,unknown>)=>Object.fromEntries(progressFields.filter(key=>key in record).map(key=>[key,record[key]]));
    return {id:event.id,kind:event.kind,changes:{before:select(before),after:select(after)}};
  }).filter(event=>JSON.stringify(event.changes.before)!==JSON.stringify(event.changes.after));
  const requirement=mapRequirement(row);
  const snapshot={requirement:kind==="progress"?{id:requirement.id,version:requirement.version,content:{title:requirement.content.title}}:requirement,
    facts:progressFacts(row,asOf),sources:sources.slice(0,10),events:kind==="progress"?progressEvents:events.slice(0,20),
    omittedSources:sources.length>10,omittedEvents:events.length>20,asOf};
  const status=enabled?"queued":"waiting_configuration";
  await c.query(`INSERT INTO requirement_ai_runs(id,owner_id,kind,requirement_id,requirement_version,snapshot,status)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,OWNER,kind,row.id,row.version,JSON.stringify(snapshot),status]);
  if(enabled) await c.query("INSERT INTO outbox(job_name,payload) VALUES('requirement.analyze',$1)",[JSON.stringify({runId:id})]);
  return {runId:id,status};
}
