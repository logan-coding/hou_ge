import {randomUUID} from "node:crypto";
import type {Pool} from "pg";
import type {z} from "zod";
import {inputSchema,retrySchema,analysisRequestSchema} from "../rules/schema.js";
import {OWNER,withRequest,lockRequirement,requireVersion,conflict,notFound,httpError} from "../repositories/transaction.js";
import {scheduleAnalysis} from "../repositories/analyses.js";

export async function submitInput(pool:Pool,data:z.infer<typeof inputSchema>,enabled:boolean) {
  return withRequest(pool,data.requestKey,"input:create",data,async c=>{
    if(data.targetId) {
      const target=await lockRequirement(c,data.targetId);
      if(data.project!==undefined && (target.content.project??"")!==data.project)throw conflict("指定需求不在所选项目范围内");
    }
    const inputId=randomUUID(),runId=randomUUID(),status=enabled?"queued":"waiting_configuration";
    await c.query("INSERT INTO requirement_inputs(id,owner_id,text,project,target_id) VALUES($1,$2,$3,$4,$5)",
      [inputId,OWNER,data.text,data.project??null,data.targetId??null]);
    await c.query("INSERT INTO requirement_ai_runs(id,owner_id,kind,input_id,status,snapshot) VALUES($1,$2,'organize',$3,$4,'{}')",
      [runId,OWNER,inputId,status]);
    if(enabled)await c.query("INSERT INTO outbox(job_name,payload) VALUES('requirement.organize',$1)",[JSON.stringify({runId})]);
    return {inputId,runId,status};
  });
}
export async function retryInput(pool:Pool,id:string,data:z.infer<typeof retrySchema>,enabled:boolean) {
  return withRequest(pool,data.requestKey,`input:retry:${id}`,data,async c=>{
    const input=(await c.query("SELECT id FROM requirement_inputs WHERE owner_id=$1 AND id=$2 FOR UPDATE",[OWNER,id])).rows[0];
    if(!input)throw notFound();
    const active=(await c.query(`SELECT id FROM requirement_ai_runs WHERE owner_id=$1 AND input_id=$2
      AND status IN ('queued','running') LIMIT 1`,[OWNER,id])).rows[0];
    if(active)throw conflict("该材料已有正在处理的任务");
    const prior=(await c.query("SELECT 1 FROM requirement_ai_runs WHERE owner_id=$1 AND input_id=$2 AND status='succeeded' LIMIT 1",[OWNER,id])).rowCount;
    const runId=randomUUID(),status=enabled?"queued":"waiting_configuration";
    await c.query(`INSERT INTO requirement_ai_runs(id,owner_id,kind,input_id,status,snapshot) VALUES($1,$2,'organize',$3,$4,$5)`,
      [runId,OWNER,id,status,JSON.stringify({reviewOnly:!!prior})]);
    if(enabled)await c.query("INSERT INTO outbox(job_name,payload) VALUES('requirement.organize',$1)",[JSON.stringify({runId})]);
    return {inputId:id,runId,status};
  });
}
export async function requestAnalysis(pool:Pool,id:string,data:z.infer<typeof analysisRequestSchema>,enabled:boolean) {
  return withRequest(pool,data.requestKey,`analysis:${id}`,data,async c=>{
    if(!enabled)throw httpError(503,"模型未启用，不能生成分析；人工管理不受影响");
    const row=await lockRequirement(c,id);requireVersion(row,data.expectedVersion);
    return scheduleAnalysis(c,row,data.kind,true);
  });
}
