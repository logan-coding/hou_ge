import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";
import {DataManagement} from "./DataManagement.js";
import {FeishuHealth} from "./FeishuHealth.js";
import type {PollHealth} from "@hou-ge/contracts";
type Action={id:string;owner:string;repo:string;pr_number:number;head_sha:string;login:string;mode:string;status:string;reason:string;pr_state:string;title:string;review_id:string|null;source_content:string;chat_id:string;message_id:string;sender_id:string;processed_at:string};
type Message={id:string;chat_id:string;message_id:string;sender_id:string;content:string;received_at:string;request_status:string|null};
type Report={id:string;kind:string;start_at:string;end_at:string;content:string};
type Settings={paused:boolean;worker:boolean;repositoryMode:string;repositories:string[];chatIds:string[];messageMode:string;modelEnabled:boolean;notificationChatId:string;exclusions:{owner:string;repo:string;pr_number:number}[];runtime?:{login:string;mode:string;lastError?:string;heartbeat?:string;feishu?:PollHealth}};
const labels:Record<string,string>={approved:"已 Approve","already-approved":"已处理",skipped:"已跳过",failed:"失败",uncertain:"结果待核对",executing:"执行中","dry-run":"演练",identified:"明确请求",ambiguous:"待确认",ignored:"未触发",daily:"日报",weekly:"周报",monthly:"月报"};
const date=(s:string)=>new Date(s).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"});
function App(){
  const [token,setToken]=useState(()=>sessionStorage.getItem("hou-ge-token")??"");
  const [entry,setEntry]=useState("");
  const [tab,setTab]=useState("actions");
  const [actions,setActions]=useState<Action[]>([]);
  const [messages,setMessages]=useState<Message[]>([]);
  const [reports,setReports]=useState<Report[]>([]);
  const [settings,setSettings]=useState<Settings>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [filter,setFilter]=useState("");
  const [notice,setNotice]=useState("");
  const api=useCallback(async(path:string,body?:unknown)=>{
    const res=await fetch(`/api/${path}`,{method:body===undefined?"GET":"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json();
    if(!res.ok)throw new Error(res.status===401?"访问口令无效，请退出后重新输入。":data.error??"请求失败");
    return data;
  },[token]);
  const refresh=useCallback(async()=>{
    if(!token)return;
    try{
      const [a,m,r,s]=await Promise.all([api("actions"),api("messages"),api("reports"),api("settings")]);
      setActions(a);setMessages(m);setReports(r);setSettings(s);setError("");
    }catch(e){setError((e as Error).message);}
  },[api,token]);
  useEffect(()=>{void refresh();const timer=setInterval(()=>void refresh(),10000);return()=>clearInterval(timer);},[refresh]);
  async function act(path:string,body:unknown){setBusy(true);setNotice("");try{const result=await api(path,body);setError("");setNotice(result.status?`核对结果：${labels[result.status]??result.status}`:result.queued?"任务已排队，由 worker 按当前模式与规则执行。":"设置已保存。");await refresh();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  if(!token)return <main className="login"><div className="eyebrow">HOU GE / PR ASSISTANT</div><h1>PR 审查助理</h1><p>连接你的请求台账，查看自动 Approve 的处理进展。</p><form onSubmit={e=>{e.preventDefault();sessionStorage.setItem("hou-ge-token",entry);setToken(entry);setEntry("");}}><label>Web 访问口令<input type="password" value={entry} onChange={e=>setEntry(e.target.value)} required autoComplete="current-password" placeholder="填写配置中的 runtime.webToken"/></label><button>进入工作台</button></form><p className="muted">口令仅保留在当前浏览器会话中。</p></main>;
  const shown=actions.filter(a=>!filter||a.status===filter);
  return <div className="shell"><aside><div className="brand">猴哥<span>PR 审查助理</span></div><nav>{[["actions","处理记录"],["messages","消息来源"],["reports","周期报告"],["data","数据管理"],["settings","运行设置"]].map(([key,title])=><button className={tab===key?"selected":""} key={key} onClick={()=>setTab(key)}>{title}</button>)}</nav><p>Approve 与代码审查、<br/>合并、交付分别记录。</p><button className="quiet" onClick={()=>{sessionStorage.removeItem("hou-ge-token");setToken("");setSettings(undefined);}}>退出</button></aside><main><header><div><div className="eyebrow">PR REQUESTS · ASIA / SHANGHAI</div><h1>{({actions:"处理记录",messages:"消息来源",reports:"周期报告",data:"数据管理",settings:"运行设置"} as Record<string,string>)[tab]}</h1></div><button className="secondary" onClick={()=>void refresh()}>刷新</button></header>{error&&<div role="alert" className="alert">{error}</div>}{notice&&<div role="status" className="notice">{notice}</div>}<section className="statusline"><span className={`dot ${settings?.worker?"online":""}`}/>{settings?.worker?"后台运行中":"后台未连接"}<span>·</span>{settings?.paused?"助理已暂停":"助理未暂停"}<span>·</span>{settings?.runtime?.mode==="live"?"真实 Approve":"Dry-run / 演练"}{settings?.runtime?.login&&<span>执行身份：{settings.runtime.login}</span>}</section>
    {settings?.runtime?.lastError&&<div className="alert">最近后台异常：{settings.runtime.lastError}</div>}
    <FeishuHealth health={settings?.runtime?.feishu}/>
    {tab==="data"&&<DataManagement api={api} workerRunning={settings?.worker??true} onDeleted={refresh}/>}
    {tab==="actions"&&<><div className="metrics">{[["最近处理",actions.length],["已 Approve",actions.filter(a=>a.status==="approved").length],["异常待核对",actions.filter(a=>["failed","uncertain","executing"].includes(a.status)).length]].map(([label,count])=><div key={label}><span>{label}</span><strong>{count}</strong></div>)}</div><div className="toolbar"><p>最近 200 条记录 · 10 秒自动更新</p><select aria-label="筛选处理状态" value={filter} onChange={e=>setFilter(e.target.value)}><option value="">全部状态</option>{["approved","already-approved","dry-run","skipped","failed","uncertain","executing"].map(s=><option value={s} key={s}>{labels[s]}</option>)}</select></div>{!shown.length?<div className="empty">暂无处理记录。后台收到关注群中的明确请求后，会在这里显示结果。</div>:shown.map(a=><article key={a.id}><div className="row"><a href={`https://github.com/${a.owner}/${a.repo}/pull/${a.pr_number}`} target="_blank" rel="noreferrer">{a.owner}/{a.repo} #{a.pr_number}</a><span className={`badge ${a.status}`}>{labels[a.status]??a.status}</span></div><h3>{a.title||"PR 请求"}</h3><p>{a.reason||"—"}</p><div className="metadata">#{a.id} · {a.mode} · {a.login} · {a.head_sha.slice(0,12)||"未读取版本"} · PR {a.pr_state||"未同步"} · {date(a.processed_at)}</div>{a.review_id&&<a className="small" href={`https://github.com/${a.owner}/${a.repo}/pull/${a.pr_number}#pullrequestreview-${a.review_id}`} target="_blank" rel="noreferrer">查看批准记录 ↗</a>}<details><summary>请求来源与操作</summary><p className="source">{a.source_content}</p><p className="metadata">群 {a.chat_id} · 消息 {a.message_id} · 发送者 {a.sender_id||"未知"}</p><div className="buttons"><button className="secondary" disabled={busy} onClick={()=>void act("exclusions",{owner:a.owner,repo:a.repo,number:a.pr_number,excluded:true})}>排除此 PR</button>{!["executing","uncertain","approved","already-approved"].includes(a.status)&&<button disabled={busy} onClick={()=>void act(`actions/${a.id}/retry`,{})}>重新处理该请求</button>}{["executing","uncertain"].includes(a.status)&&<button disabled={busy} onClick={()=>void act(`actions/${a.id}/reconcile`,{})}>核对远端结果</button>}</div></details></article>)}</>}
    {tab==="messages"&&<><p className="muted">最近 200 条 PR 来源记录。新记录仅保存 PR 链接与来源标识，普通聊天不保存；链接移除时仅记录失效修订。</p>{!messages.length&&<div className="empty">尚未接收到 PR 链接。</div>}{messages.map(m=><article key={m.id}><div className="row"><span className="metadata">{date(m.received_at)}</span><span className="badge">{m.request_status?labels[m.request_status]:"待处理"}</span></div><p className="source">{m.content||"PR 链接已移除"}</p><div className="metadata">{m.chat_id} · {m.message_id} · {m.sender_id||"未知发送者"}</div></article>)}</>}
    {tab==="reports"&&<><div className="toolbar"><p>上海时区 · 请求、PR、Approve 分别统计</p><div className="buttons">{["daily","weekly","monthly"].map(kind=><button className="secondary" key={kind} disabled={busy} onClick={()=>void act("reports",{kind,previous:false})}>生成{labels[kind]}</button>)}</div></div><p className="muted">自动调度：每日 08:00、周一 08:00、每月 1 日 08:00 生成完整上一周期。手动生成截至当前时刻的报告。</p>{!reports.length&&<div className="empty">还没有报告，生成任务由后台 worker 执行。</div>}{reports.map(r=><article key={r.id}><h3>{labels[r.kind]} #{r.id}</h3><p className="metadata">{date(r.start_at)} 至 {date(r.end_at)}</p><details><summary>查看报告与事实依据</summary><pre>{r.content}</pre></details></article>)}</>}
    {tab==="settings"&&settings&&<><article><div className="row"><h3>自动处理</h3><button disabled={busy} onClick={()=>void act("controls",{paused:!settings.paused})}>{settings.paused?"恢复助理":"暂停助理"}</button></div><p>暂停后停止尚未执行的动作。恢复后可从处理记录重新处理被跳过的请求。</p><dl><dt>仓库范围</dt><dd>{settings.repositoryMode==="any"?"任意可访问仓库":settings.repositories.join("、")}</dd><dt>关注群</dt><dd>{settings.chatIds.join("、")}</dd><dt>消息模式</dt><dd>{settings.messageMode==="events"?"实时事件 + 历史补拉":"准实时轮询"}</dd><dt>请求理解</dt><dd>{settings.modelEnabled?"明确规则 + PI":"明确规则"}</dd><dt>通知目标</dt><dd>{settings.notificationChatId||"未配置，仅在台账查看异常"}</dd></dl><p className="muted">草稿跳过；首次启动之前的历史不处理；新提交需要新的明确群请求。真实 Approve 由 worker 的 APPROVE_ENABLED 开关控制。修改本地配置后，待执行动作会重新核对范围；切换接入模式、数据库或监听凭据请重启服务。</p><button className="secondary" disabled={busy} onClick={()=>void act("settings/reload",{})}>校验并重新读取配置</button></article><article><h3>已排除的 PR</h3>{!settings.exclusions.length?<p className="muted">暂无排除项。</p>:settings.exclusions.map(e=><div className="row exclusion" key={`${e.owner}/${e.repo}#${e.pr_number}`}><span>{e.owner}/{e.repo} #{e.pr_number}</span><button className="secondary" disabled={busy} onClick={()=>void act("exclusions",{owner:e.owner,repo:e.repo,number:e.pr_number,excluded:false})}>取消排除</button></div>)}</article></>}
  </main></div>;
}
createRoot(document.getElementById("root")!).render(<React.StrictMode><App/></React.StrictMode>);
