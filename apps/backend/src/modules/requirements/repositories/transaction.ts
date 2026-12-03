import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";

export const OWNER = "installation";
export function httpError(statusCode:number,message:string) {return Object.assign(new Error(message),{statusCode});}
export function notFound() {return httpError(404,"需求记录不存在");}
export function conflict(message="记录已变化，请刷新后重试") {return httpError(409,message);}

/** Serialize equal request keys, including concurrent first attempts, and persist the original response. */
export async function withRequest<T>(pool:Pool,key:string,scope:string,body:unknown,fn:(c:PoolClient)=>Promise<T>):Promise<T> {
  const fingerprint=createHash("sha256").update(JSON.stringify({scope,body})).digest("hex");
  const c=await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`${OWNER}:${key}`]);
    const prior=(await c.query("SELECT fingerprint,response FROM requirement_requests WHERE owner_id=$1 AND request_key=$2",[OWNER,key])).rows[0];
    if(prior) {
      if(prior.fingerprint!==fingerprint) throw conflict("请求键已用于其他内容，请使用新的请求键");
      await c.query("COMMIT");
      return prior.response as T;
    }
    const response=await fn(c);
    await c.query("INSERT INTO requirement_requests(owner_id,request_key,fingerprint,response) VALUES($1,$2,$3,$4)",
      [OWNER,key,fingerprint,JSON.stringify(response)]);
    await c.query("COMMIT");
    return response;
  } catch(e) {await c.query("ROLLBACK");throw e;} finally {c.release();}
}
export async function lockRequirement(c:PoolClient,id:string) {
  const row=(await c.query("SELECT * FROM requirements WHERE owner_id=$1 AND id=$2 FOR UPDATE",[OWNER,id])).rows[0];
  if(!row) throw notFound();
  return row;
}
export function requireVersion(row:{version:number},version:number) {if(row.version!==version)throw conflict();}
/** pg parses DATE as local midnight; UTC conversion would shift the calendar date. */
export function dateOnly(value:string|Date|null):string|null {
  if(value===null || value===undefined)return null;
  if(typeof value==="string")return value.slice(0,10);
  return `${value.getFullYear()}-${String(value.getMonth()+1).padStart(2,"0")}-${String(value.getDate()).padStart(2,"0")}`;
}
export function mapRequirement(row:any) {
  return {id:String(row.id),content:row.content,manualProtected:row.manual_protected,fieldSources:row.field_sources,status:row.status,
    priority:row.priority,dueOn:dateOnly(row.due_on),progress:row.progress,blocker:row.blocker,
    progressUpdatedAt:row.progress_updated_at,completedAt:row.completed_at,completedBy:row.completed_by,
    version:row.version,createdAt:row.created_at,updatedAt:row.updated_at};
}
