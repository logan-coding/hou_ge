import React from "react";
import type {PollHealth} from "@hou-ge/contracts";

const date=(value:string)=>new Date(value).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"});
export function FeishuHealth({health}:{health?:PollHealth}){
  if(!health)return null;
  if(health.status==="starting")return <div className="metadata">飞书读取状态确认中，等待首次完整轮询。</div>;
  if(health.status==="error")return <div role="alert" className="alert">
    飞书读取失败，等待重试（连续 {health.consecutiveFailures} 轮）。
    {health.lastErrorAt&&<div>最近失败：{date(health.lastErrorAt)}</div>}
    {health.lastSuccessAt&&<div>最近成功：{date(health.lastSuccessAt)}</div>}
    <details><summary>查看错误详情</summary><pre>{health.lastError}</pre></details>
  </div>;
  if(health.recoveredAt&&health.lastError)return <div role="status" className="notice">
    飞书读取已恢复 · 恢复时间：{date(health.recoveredAt)}
    {health.lastSuccessAt&&<div>最近成功：{date(health.lastSuccessAt)}</div>}
    <details><summary>查看历史异常{health.lastErrorAt ? `（${date(health.lastErrorAt)}）` : ""}</summary><pre>{health.lastError}</pre></details>
  </div>;
  return <div className="metadata">飞书读取正常{health.lastSuccessAt ? ` · 最近成功：${date(health.lastSuccessAt)}` : ""}</div>;
}
