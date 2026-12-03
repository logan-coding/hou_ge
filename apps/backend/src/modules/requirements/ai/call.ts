import type {AppConfig} from "../../../config/load.js";
import {runAgentDetailed} from "../../../runtime/pi/agent.js";

type Usage={input:number;output:number;totalTokens:number};
export type ModelCall=(prompt:string,input:string)=>Promise<{text:string;stopReason:string;usage:unknown}>;
export class StructuredFailure extends Error {
  constructor(readonly usage:Usage|null) {super("模型调用失败，或结果不完整、不符合格式及来源约束");}
}
export function modelCaller(config:AppConfig):ModelCall {
  const bounded=config.model?{...config,model:{...config.model,timeoutSeconds:Math.min(config.model.timeoutSeconds,180)}}:config;
  return (prompt,input)=>runAgentDetailed(bounded,prompt,input,[],1,4096);
}
function recordedUsage(value:unknown):Usage|null {
  if(!value || typeof value!=="object")return null;
  const v=value as Record<string,unknown>;
  if(![v.input,v.output,v.totalTokens].every(n=>typeof n==="number" && Number.isFinite(n) && n>=0))return null;
  return {input:v.input as number,output:v.output as number,totalTokens:v.totalTokens as number};
}
/** No partial output is accepted. At most one corrective call is allowed per attempt. */
export async function structured<T>(call:ModelCall,prompt:string,input:unknown,validate:(value:unknown)=>T) {
  let usage:Usage|null={input:0,output:0,totalTokens:0};
  const serialized=JSON.stringify(input);
  if(serialized.length>220_000)throw new Error("模型上下文超限，请分批提交材料或减少关联内容");
  for(let attempt=0;attempt<2;attempt++) {
    // The total budget is two calls, including transient retries and format corrections.
    let output:Awaited<ReturnType<ModelCall>>;
    try {output=await call(attempt?`${prompt}\n上次输出不符合格式或引用约束，请仅返回满足约束的完整 JSON。`:prompt,serialized);}
    catch {usage=null;if(attempt===0)await new Promise(resolve=>setTimeout(resolve,250));continue;}
    const reported=recordedUsage(output.usage);
    usage=usage && reported ? {input:usage.input+reported.input,output:usage.output+reported.output,totalTokens:usage.totalTokens+reported.totalTokens} : null;
    try {
      if(output.stopReason!=="stop" || !output.text.trim() || output.text.length>65_536)throw new Error("Incomplete model output");
      return {value:validate(JSON.parse(output.text)),usage};
    } catch {}
  }
  throw new StructuredFailure(usage);
}
