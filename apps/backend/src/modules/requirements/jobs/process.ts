import {randomUUID} from "node:crypto";
import type {Pool,PoolClient} from "pg";
import type {AppConfig} from "../../../config/load.js";
import {redact} from "../../../config/load.js";
import {OWNER,mapRequirement} from "../repositories/transaction.js";
import {scheduleAnalysis} from "../repositories/analyses.js";
import {structured,modelCaller,StructuredFailure,type ModelCall} from "../ai/call.js";
import {verifyOrganized,verifyAnalysis,type Organized} from "../ai/schemas.js";
import {contentSchema,type Content} from "../rules/schema.js";
import {ANALYZE_PROMPT,ORGANIZE_PROMPT} from "../ai/prompts.js";

type Candidate={id:string;version:number;content:Content;status:string};
type DeferredSuggestion={fields:Content;reason:string};
/** Only identifiers explicitly introduced as internal requirement numbers qualify. */
function referenceMatches(text:string) {
  return [...text.matchAll(/需求\s*(?:(?:编号|ID)\s*[:：#]?\s*|#\s*)([0-9]+)/giu)];
}
function internalReferences(text:string) {
  return [...new Set(referenceMatches(text).map(m=>m[1]))];
}
function validInternalId(id:string) {
  return /^[1-9][0-9]{0,18}$/.test(id) && BigInt(id)<=9223372036854775807n;
}
function uniqueSourceOffset(text:string,evidence:string) {
  const start=text.indexOf(evidence);
  return start>=0 && text.indexOf(evidence,start+1)===-1 ? start : -1;
}
function referenceCoversFields(item:Organized["items"][number],id:string) {
  const match=referenceMatches(item.evidence).find(value=>value[1]===id);
  if(!match || match.index===undefined)return false;
  const before=item.evidence.slice(0,match.index),after=item.evidence.slice(match.index);
  const left=Math.max(...["。","！","？","!","?","；",";","\n"].map(mark=>before.lastIndexOf(mark)))+1;
  const next=after.search(/[。！？!?；;\n]/u),right=next<0?item.evidence.length:match.index+next+1;
  const clause=item.evidence.slice(left,right);
  return Object.values(item.fields).every(field=>!field || clause.includes(field.evidence));
}
async function proposal(c:PoolClient,run:any,item:Organized["items"][number],kind:"association"|"content"|"new",
  fields:Content,candidates:Candidate[],requirementId?:string,baseVersion?:number,reason?:string,deferredSuggestions:DeferredSuggestion[]=[]) {
  const candidateVersions=Object.fromEntries(candidates.map(v=>[v.id,v.version]));
  const id=randomUUID();
  await c.query(`INSERT INTO requirement_update_proposals(id,owner_id,input_id,run_id,requirement_id,base_version,kind,data)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[id,OWNER,run.input_id,run.id,requirementId??null,baseVersion??null,kind,
    JSON.stringify({fields,fragmentId:item.fragmentId,evidence:item.evidence,candidateVersions,
      candidateIds:candidates.map(c=>c.id),candidateTitles:Object.fromEntries(candidates.map(c=>[c.id,c.content.title??""])),intent:item.intent,reason,deferredSuggestions})]);
  return id;
}
async function insertLink(c:PoolClient,run:any,item:Organized["items"][number],id:string) {
  await c.query(`INSERT INTO requirement_input_links(owner_id,input_id,fragment_id,requirement_id,evidence,run_id)
    VALUES($1,$2,$3,$4,$5,$6)`,[OWNER,run.input_id,item.fragmentId,id,item.evidence,run.id]);
}
async function applyOrganized(c:PoolClient,run:any,input:any,candidates:Candidate[],result:Organized,modelEnabled:boolean) {
  const outcomes:{fragmentId:string;kind:string;requirementId?:string;proposalIds:string[]}[]=[];
  for(const [index,modelItem] of result.items.entries()) {
    const offset=uniqueSourceOffset(input.text,modelItem.evidence);
    // A server-assigned source span stays stable across model reruns. Repeated
    // evidence has no unique position and therefore needs human confirmation.
    const item={...modelItem,fragmentId:offset>=0?`source:${offset}:${modelItem.evidence.length}`:`review:${run.id}:${index}`};
    let fields=contentSchema.parse(Object.fromEntries(Object.entries(item.fields).map(([key,field])=>[key,field!.value])));
    if(input.project) fields={...fields,project:input.project};
    const references=internalReferences(item.evidence);
    const candidateIds=new Set([...item.candidateIds,...(item.targetId?[item.targetId]:[]),...references]);
    let relevant=candidates.filter(c=>candidateIds.has(c.id));
    let target=input.target_id ? String(input.target_id) : undefined;
    const overlapping=offset>=0 && result.items.some((other,otherIndex)=>{
      if(otherIndex===index)return false;
      const otherOffset=uniqueSourceOffset(input.text,other.evidence);
      return otherOffset>=0 && offset<otherOffset+other.evidence.length && otherOffset<offset+item.evidence.length;
    });
    if(!target && offset>=0 && !overlapping && item.intent==="existing" && references.length===1 &&
      referenceCoversFields(item,references[0]) &&
      candidates.some(c=>c.id===references[0]) && (!item.targetId || item.targetId===references[0]))target=references[0];
    if(target && !relevant.some(c=>c.id===target))relevant=[...relevant,...candidates.filter(c=>c.id===target)];
    const suggestionFields:{fields:Content;reason:string}[]=[];
    // A derived acceptance criterion is not an established requirement. Only a
    // verbatim, source-backed criterion may be applied without human review.
    if(item.fields.acceptance && (item.fields.acceptance.basis!=="explicit" ||
      !/验收|交付标准|通过条件|接受条件|合格标准|完成条件|acceptance|success criteria/i.test(item.fields.acceptance.evidence))) {
      suggestionFields.push({fields:{acceptance:item.fields.acceptance.value},reason:"材料未明确标注并逐字给出验收标准，需人工确认"});
      delete fields.acceptance;
    }
    for(const suggestion of item.suggestions) {
      const parsed=contentSchema.safeParse({[suggestion.field]:suggestion.value});
      if(!parsed.success)throw new Error("Invalid suggested content type");
      suggestionFields.push({fields:parsed.data,reason:suggestion.reason});
    }
    const proposalIds:string[]=[];
    if(run.snapshot?.reviewOnly) {
      // Reorganization never creates or applies content automatically.
      const matches=offset<0?[]:(await c.query(`SELECT requirement_id::text,fragment_id FROM requirement_input_links
        WHERE owner_id=$1 AND input_id=$2 AND evidence=$3 LIMIT 2`,[OWNER,run.input_id,item.evidence])).rows;
      const existing=matches.length===1?matches[0]:undefined;
      if(existing) {
        const current=(await c.query("SELECT * FROM requirements WHERE owner_id=$1 AND id=$2 FOR UPDATE",[OWNER,existing.requirement_id])).rows[0];
        if(current) {
          const linkedItem={...item,fragmentId:existing.fragment_id};
          const diff=Object.fromEntries(Object.entries(fields).filter(([k,v])=>JSON.stringify(current.content[k])!==JSON.stringify(v))) as Content;
          if(Object.keys(diff).length)proposalIds.push(await proposal(c,run,linkedItem,"content",diff,[],String(current.id),current.version));
          for(const s of suggestionFields)proposalIds.push(await proposal(c,run,linkedItem,"content",s.fields,[],String(current.id),current.version,s.reason));
          outcomes.push({fragmentId:item.fragmentId,kind:"review",requirementId:String(current.id),proposalIds});continue;
        }
      }
      proposalIds.push(await proposal(c,run,item,relevant.length?"association":"new",fields,relevant,undefined,undefined,undefined,suggestionFields));
      outcomes.push({fragmentId:item.fragmentId,kind:"pending",proposalIds});continue;
    }
    if(!target && (item.intent!=="new" || relevant.length>0 || !fields.title || references.length>0 || offset<0)) {
      proposalIds.push(await proposal(c,run,item,relevant.length?"association":"new",fields,relevant,undefined,undefined,undefined,suggestionFields));
      outcomes.push({fragmentId:item.fragmentId,kind:"pending",proposalIds});continue;
    }
    if(!target) {
      const protection=input.project?{project:true}:{};
      const sources=Object.fromEntries(Object.keys(fields).map(key=>[key,key==="project" && input.project ? {type:"human",actor:"installation"} :
        {type:"input",inputId:run.input_id,runId:run.id,evidence:item.fields[key as keyof typeof item.fields]?.evidence??item.evidence,basis:item.fields[key as keyof typeof item.fields]?.basis??"summary"}]));
      const row=(await c.query(`INSERT INTO requirements(owner_id,content,manual_protected,field_sources) VALUES($1,$2,$3,$4) RETURNING *`,
        [OWNER,JSON.stringify(fields),JSON.stringify(protection),JSON.stringify(sources)])).rows[0];target=String(row.id);
      await insertLink(c,run,item,target);
      await c.query(`INSERT INTO requirement_events(owner_id,requirement_id,version,actor_type,actor,kind,changes,input_id,run_id)
        VALUES($1,$2,1,'ai','organizer','created',$3,$4,$5)`,[OWNER,target,JSON.stringify({after:mapRequirement(row)}),run.input_id,run.id]);
      for(const s of suggestionFields)proposalIds.push(await proposal(c,run,item,"content",s.fields,[],target,row.version,s.reason));
      await scheduleAnalysis(c,row,"content",modelEnabled);
      outcomes.push({fragmentId:item.fragmentId,kind:"created",requirementId:target,proposalIds});continue;
    }
    const row=(await c.query("SELECT * FROM requirements WHERE owner_id=$1 AND id=$2 FOR UPDATE",[OWNER,target])).rows[0];
    if(!row)throw new Error("Target no longer exists");
    if(input.project && (row.content.project??"")!==input.project)throw new Error("Target moved outside the permitted project");
    const snapshot=candidates.find(candidate=>candidate.id===target);
    if(!snapshot)throw new Error("Target is outside candidate snapshot");
    const safe:Record<string,unknown>={},suggested:Record<string,unknown>={};
    for(const [key,value] of Object.entries(fields)) {
      if(JSON.stringify(row.content[key])===JSON.stringify(value))continue;
      if(row.version!==snapshot.version || ["done","cancelled"].includes(row.status) || row.manual_protected[key] ||
        (key==="project" && (row.content.project??"")!==value))suggested[key]=value;
      else safe[key]=value;
    }
    let updated=row;
    if(Object.keys(safe).length) {
      const sources={...row.field_sources,...Object.fromEntries(Object.keys(safe).map(key=>[key,
        {type:"input",inputId:run.input_id,runId:run.id,evidence:item.fields[key as keyof typeof item.fields]?.evidence??item.evidence,basis:item.fields[key as keyof typeof item.fields]?.basis??"summary"}]))};
      updated=(await c.query(`UPDATE requirements SET content=$3,field_sources=$5,version=version+1,updated_at=now()
        WHERE owner_id=$1 AND id=$2 AND version=$4 RETURNING *`,[OWNER,target,JSON.stringify({...row.content,...safe}),row.version,JSON.stringify(sources)])).rows[0];
      if(!updated)throw new Error("Concurrent requirement update");
      await c.query(`INSERT INTO requirement_events(owner_id,requirement_id,version,actor_type,actor,kind,changes,input_id,run_id)
        VALUES($1,$2,$3,'ai','organizer','content_updated',$4,$5,$6)`,[OWNER,target,updated.version,
        JSON.stringify({before:mapRequirement(row),after:mapRequirement(updated)}),run.input_id,run.id]);
    }
    await insertLink(c,run,item,target);
    if(Object.keys(suggested).length)proposalIds.push(await proposal(c,run,item,"content",suggested,[],target,updated.version));
    for(const s of suggestionFields)proposalIds.push(await proposal(c,run,item,"content",s.fields,[],target,updated.version,s.reason));
    if(Object.keys(safe).length)await scheduleAnalysis(c,updated,"content",modelEnabled);
    outcomes.push({fragmentId:item.fragmentId,kind:Object.keys(safe).length?"updated":"linked",requirementId:target,proposalIds});
  }
  return {items:outcomes};
}
async function loadCandidates(pool:Pool,input:any):Promise<Candidate[]> {
  if(input.target_id) {
    return (await pool.query(`SELECT id::text,version,content,status FROM requirements WHERE owner_id=$1
      AND id=$2 AND ($3::text IS NULL OR content->>'project'=$3)`,[OWNER,input.target_id,input.project])).rows;
  }
  const ids=internalReferences(input.text).filter(validInternalId);
  const explicit=(await pool.query(`SELECT id::text,version,content,status FROM requirements WHERE owner_id=$1
    AND id=ANY($2::bigint[]) AND ($3::text IS NULL OR content->>'project'=$3)
    ORDER BY array_position($2::bigint[],id) LIMIT 20`,[OWNER,ids,input.project])).rows;
  const recent=(await pool.query(`SELECT id::text,version,content,status FROM requirements WHERE owner_id=$1
    AND NOT (id=ANY($2::bigint[])) AND ($3::text IS NULL OR content->>'project'=$3)
    ORDER BY updated_at DESC,id DESC LIMIT $4`,[OWNER,explicit.map(c=>c.id),input.project,20-explicit.length])).rows;
  return [...explicit,...recent];
}
/** Execute a single run. Attempts carry a lease token; a late model response can never commit. */
export async function processRequirementRun(pool:Pool,config:AppConfig,runId:string,call:ModelCall=modelCaller(config)) {
  if(!config.model?.enabled) {
    await pool.query(`UPDATE requirement_ai_runs SET status='waiting_configuration',updated_at=now()
      WHERE owner_id=$1 AND id=$2 AND status='queued'`,[OWNER,runId]);return;
  }
  const token=randomUUID(),seconds=Math.min(config.model.timeoutSeconds,180)*2+60;
  const run=(await pool.query(`UPDATE requirement_ai_runs SET status='running',attempt=attempt+1,attempt_token=$3,
    lease_until=now()+$4*interval '1 second',updated_at=now(),error=''
    WHERE owner_id=$1 AND id=$2 AND status='queued' AND attempt<3 RETURNING *`,[OWNER,runId,token,seconds])).rows[0];
  if(!run)return;
  try {
    let value:unknown,usage:unknown=null,input:any,candidates:Candidate[]=[];
    if(run.kind==="organize") {
      input=(await pool.query("SELECT * FROM requirement_inputs WHERE owner_id=$1 AND id=$2",[OWNER,run.input_id])).rows[0];
      if(!input)throw new Error("Source material not found");
      candidates=await loadCandidates(pool,input);
      if(input.target_id && !candidates.some(c=>c.id===String(input.target_id)))throw new Error("Target no longer belongs to the selected project");
      const generated=await structured(call,ORGANIZE_PROMPT,{text:input.text,project:input.project,targetId:input.target_id?String(input.target_id):null,candidates},
        data=>verifyOrganized(data,input.text,candidates));value=generated.value;usage=generated.usage;
    } else {
      const generated=await structured(call,ANALYZE_PROMPT,{kind:run.kind,...run.snapshot},data=>verifyAnalysis(data,run.snapshot));
      value=generated.value;usage=generated.usage;
    }
    const c=await pool.connect();
    try {
      await c.query("BEGIN");
      const active=(await c.query(`SELECT * FROM requirement_ai_runs WHERE owner_id=$1 AND id=$2
        AND status='running' AND attempt_token=$3 AND lease_until>now() FOR UPDATE`,[OWNER,runId,token])).rows[0];
      if(!active){await c.query("ROLLBACK");return;}
      let stored:unknown=value;
      if(active.kind==="organize") stored={...(await applyOrganized(c,active,input,candidates,value as Organized,!!config.model?.enabled)),organized:value};
      else await c.query(`INSERT INTO requirement_analyses(id,owner_id,run_id,requirement_id,kind,requirement_version,as_of,snapshot,result)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[randomUUID(),OWNER,runId,active.requirement_id,active.kind,active.requirement_version,
        active.snapshot.asOf,JSON.stringify(active.snapshot),JSON.stringify(value)]);
      await c.query(`UPDATE requirement_ai_runs SET status='succeeded',result=$3,usage=$4,attempt_token=NULL,lease_until=NULL,updated_at=now()
        WHERE owner_id=$1 AND id=$2`,[OWNER,runId,JSON.stringify(stored),usage && active.attempt===1?JSON.stringify(usage):null]);
      await c.query("COMMIT");
    } catch(error) {await c.query("ROLLBACK");throw error;} finally {c.release();}
  } catch(error) {
    // Do not put raw model output, material or secrets in the status/log.
    const message=redact(config,error).slice(0,400);
    await pool.query(`UPDATE requirement_ai_runs SET status='failed',error=$4,usage=$5,attempt_token=NULL,lease_until=NULL,updated_at=now()
      WHERE owner_id=$1 AND id=$2 AND status='running' AND attempt_token=$3`,[OWNER,runId,token,message,
      run.attempt===1 && error instanceof StructuredFailure && error.usage ? JSON.stringify(error.usage) : null]);
  }
}
