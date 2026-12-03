import type {WorkerRuntime} from "./RuntimeStatus.js";

type Runtime={ready?:boolean;heartbeat?:string;activeErrors?:Record<string,unknown>};
export type AssistantHealth={healthy:boolean;label:string};
export function workerHealth(worker:boolean,runtime?:Runtime,requestError=""):AssistantHealth {
 if(requestError)return {healthy:false,label:"状态读取失败"};
 if(!worker)return {healthy:false,label:"未连接"};
 if(!runtime)return {healthy:false,label:"等待详情"};
 if(!runtime.ready)return {healthy:false,label:"启动中"};
 const heartbeat=Date.parse(runtime.heartbeat??"");
 if(!Number.isFinite(heartbeat)||Date.now()-heartbeat>90_000)return {healthy:false,label:"心跳异常"};
 if(Object.keys(runtime.activeErrors??{}).length)return {healthy:false,label:"运行异常"};
 return {healthy:true,label:"运行中"};
}
export function prHealth(worker:boolean,runtime:WorkerRuntime|undefined,paused:boolean,requestError=""):AssistantHealth {
 const state=workerHealth(worker,runtime,requestError);
 if(state.healthy&&runtime?.feishu?.status==="error")return {healthy:false,label:"飞书异常"};
 if(state.healthy&&paused)return {healthy:false,label:"已暂停"};
 return state;
}
