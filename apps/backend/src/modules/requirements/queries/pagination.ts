import {z} from "zod";
import {httpError} from "../repositories/transaction.js";

export const cursorPageSchema=z.object({
  limit:z.coerce.number().int().min(1).max(100).default(25),
  cursor:z.string().max(512).optional()
});
const cursorSchema=z.object({
  time:z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  id:z.string().max(64)
}).strict();
export function decodeCursor(value?:string,idType:"uuid"|"bigint"="uuid") {
  if(!value)return null;
  try {
    const cursor=cursorSchema.parse(JSON.parse(Buffer.from(value,"base64url").toString("utf8")));
    if(idType==="uuid")z.uuid().parse(cursor.id);
    else if(!/^[1-9][0-9]{0,18}$/.test(cursor.id)||BigInt(cursor.id)>9223372036854775807n)throw new Error("Invalid bigint");
    return cursor;
  }
  catch {throw httpError(400,"无效分页游标");}
}
export function cursorPage<T extends {id:string;cursor_time:string}>(rows:T[],limit:number) {
  const hasMore=rows.length>limit,items=rows.slice(0,limit);
  const last=items.at(-1);
  const nextCursor=hasMore&&last?Buffer.from(JSON.stringify({time:last.cursor_time,id:last.id})).toString("base64url"):null;
  return {items:items.map(({cursor_time:_,...row})=>row),nextCursor};
}
export const cursorTime=(column:string)=>`to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
