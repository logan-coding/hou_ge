import type {Pool} from "pg";
import type {z} from "zod";
import {randomUUID} from "node:crypto";
import {resolveSchema,contentSchema} from "../rules/schema.js";
import {OWNER,withRequest,lockRequirement,requireVersion,conflict,notFound,mapRequirement} from "../repositories/transaction.js";
import {scheduleAnalysis} from "../repositories/analyses.js";

type Resolution=z.infer<typeof resolveSchema>;
export async function resolveProposal(pool:Pool,id:string,data:Resolution,actor:string,enabled:boolean) {
  return withRequest(pool,data.requestKey,`proposal:${id}`,data,async c=>{
    const p=(await c.query("SELECT * FROM requirement_update_proposals WHERE owner_id=$1 AND id=$2 FOR UPDATE",[OWNER,id])).rows[0];
    if(!p)throw notFound();if(p.state!=="pending")throw conflict("建议已处理，请刷新");
    if(data.action==="reject") {
      await c.query("UPDATE requirement_update_proposals SET state='rejected',resolution=$3,resolved_at=now() WHERE owner_id=$1 AND id=$2",[OWNER,id,JSON.stringify({action:"reject",actor})]);
      return {state:"rejected"};
    }
    const info=p.data as {fields:unknown;fragmentId?:string;evidence?:string;candidateVersions?:Record<string,number>;
      deferredSuggestions?:{fields:unknown;reason:string}[]};
    if(data.title!==undefined && data.action!=="create")throw conflict("补充标题仅用于确认新建");
    const fields=contentSchema.parse({...contentSchema.parse(info.fields),...(data.title?{title:data.title}:{})});
    const deferred=(info.deferredSuggestions??[]).map(s=>({fields:contentSchema.parse(s.fields),reason:s.reason}));
    let targetId:string|undefined=p.requirement_id?String(p.requirement_id):undefined;
    if(p.kind==="content") {
      if(data.action!=="accept" || !targetId || data.targetId)throw conflict("该建议只能采纳或拒绝");
    } else if(data.action==="link") {
      if(!data.targetId || !info.candidateVersions || !(data.targetId in info.candidateVersions))throw conflict("目标不在原候选范围内，请重新整理");
      targetId=data.targetId;
    } else if(data.action==="create") {
      if(data.targetId || !fields.title)throw conflict("建议缺少创建需求所需标题");
      targetId=undefined;
    } else throw conflict("请选择候选需求、确认新建或拒绝");
    let updated:any;
    if(targetId) {
      const row=await lockRequirement(c,targetId);
      if(!data.expectedVersion)throw conflict("采纳前请刷新需求版本");
      requireVersion(row,data.expectedVersion);
      const base=p.kind==="content"?p.base_version:info.candidateVersions?.[targetId];
      if(base!==row.version)throw conflict("建议基于旧版本，请重新整理");
      if(data.action==="link") {
        // Confirming provenance is not consent to overwrite content, especially
        // fields protected by earlier human edits.
        updated=(await c.query(`UPDATE requirements SET version=version+1,updated_at=now()
          WHERE owner_id=$1 AND id=$2 AND version=$3 RETURNING *`,[OWNER,targetId,row.version])).rows[0];
        const diff=Object.fromEntries(Object.entries(fields).filter(([key,value])=>JSON.stringify(row.content[key])!==JSON.stringify(value)));
        if(Object.keys(diff).length)deferred.unshift({fields:contentSchema.parse(diff),reason:"关联已确认；内容修改需单独采纳"});
      } else {
        const protect={...row.manual_protected,...Object.fromEntries(Object.keys(fields).map(k=>[k,true]))};
        const sources={...row.field_sources,...Object.fromEntries(Object.keys(fields).map(k=>[k,{type:"human",actor}]))};
        updated=(await c.query(`UPDATE requirements SET content=$3,manual_protected=$4,field_sources=$6,version=version+1,updated_at=now()
          WHERE owner_id=$1 AND id=$2 AND version=$5 RETURNING *`,[OWNER,targetId,JSON.stringify({...row.content,...fields}),JSON.stringify(protect),row.version,JSON.stringify(sources)])).rows[0];
      }
      if(!updated)throw conflict();
      await c.query(`INSERT INTO requirement_events(owner_id,requirement_id,version,actor_type,actor,kind,changes,input_id,run_id)
        VALUES($1,$2,$3,'human',$4,$5,$6,$7,$8)`,
        [OWNER,targetId,updated.version,actor,data.action==="link"?"source_linked":"proposal_accepted",JSON.stringify({before:mapRequirement(row),after:mapRequirement(updated),proposalId:id}),p.input_id,p.run_id]);
    } else {
      const protect=Object.fromEntries(Object.keys(fields).map(k=>[k,true]));
      const sources=Object.fromEntries(Object.keys(fields).map(k=>[k,{type:"human",actor}]));
      updated=(await c.query("INSERT INTO requirements(owner_id,content,manual_protected,field_sources) VALUES($1,$2,$3,$4) RETURNING *",
        [OWNER,JSON.stringify(fields),JSON.stringify(protect),JSON.stringify(sources)])).rows[0];targetId=String(updated.id);
      await c.query(`INSERT INTO requirement_events(owner_id,requirement_id,version,actor_type,actor,kind,changes,input_id,run_id)
        VALUES($1,$2,1,'human',$3,'proposal_created',$4,$5,$6)`,[OWNER,targetId,actor,JSON.stringify({after:mapRequirement(updated),proposalId:id}),p.input_id,p.run_id]);
    }
    if(info.fragmentId) {
      const link=await c.query(`INSERT INTO requirement_input_links(owner_id,input_id,fragment_id,requirement_id,evidence,run_id)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(owner_id,input_id,fragment_id) DO NOTHING RETURNING requirement_id`,
        [OWNER,p.input_id,info.fragmentId,targetId,info.evidence??"",p.run_id]);
      if(!link.rowCount) {
        const old=(await c.query("SELECT requirement_id::text FROM requirement_input_links WHERE owner_id=$1 AND input_id=$2 AND fragment_id=$3",[OWNER,p.input_id,info.fragmentId])).rows[0];
        if(old?.requirement_id!==targetId)throw conflict("材料片段已关联到其他需求");
      }
    }
    if(p.kind!=="content")for(const suggestion of deferred) {
      if(!Object.keys(suggestion.fields).length)continue;
      await c.query(`INSERT INTO requirement_update_proposals(id,owner_id,input_id,run_id,requirement_id,base_version,kind,data)
        VALUES($1,$2,$3,$4,$5,$6,'content',$7)`,[randomUUID(),OWNER,p.input_id,p.run_id,targetId,updated.version,
        JSON.stringify({fields:suggestion.fields,fragmentId:info.fragmentId,evidence:info.evidence,reason:suggestion.reason})]);
    }
    await c.query("UPDATE requirement_update_proposals SET state='accepted',resolution=$3,resolved_at=now() WHERE owner_id=$1 AND id=$2",[OWNER,id,JSON.stringify({action:data.action,requirementId:targetId})]);
    const analysis=await scheduleAnalysis(c,updated,"content",enabled);
    return {state:"accepted",requirement:mapRequirement(updated),analysis};
  });
}
