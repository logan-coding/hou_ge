import React,{useEffect,useRef,useState} from "react";
import type {PollHealth} from "@hou-ge/contracts";

type RuntimeErrorDetail = {message:string;at:string};

export type WorkerRuntime = {
  pid?: number;
  startedAt?: string;
  ready?: boolean;
  sendFeishu?: boolean;
  login: string;
  mode: string;
  heartbeat?: string;
  lastError?: string;
  lastErrorAt?: string;
  lastErrorResolvedAt?: string;
  activeErrors?: Record<string,RuntimeErrorDetail>;
  feishu?: PollHealth;
};

type RuntimeSummaryProps = {
  worker: boolean;
  paused: boolean;
  runtime?: WorkerRuntime;
};

type SystemAlertModalProps = {
  requestError: string;
  loaded: boolean;
  worker: boolean;
  runtime?: WorkerRuntime;
};

type Issue = {
  key: string;
  severity: "error" | "warning";
  title: string;
  meta?: string;
  summary?: string;
  message?: string;
  detail?: string;
};

const HEARTBEAT_STALE_MS=90_000;
const LEGACY_ERROR_FRESH_MS=5*60_000;
const SEPARATOR="\u00b7";
const errorLabels:Record<string,string>={
  pr:"PR 处理",report:"报告生成",notification:"通知投递",
  outbox:"任务分发",sync:"状态同步",events:"飞书事件",
};

function timestamp(value?: string) {
  if(!value)return Number.NaN;
  return Date.parse(value);
}

function date(value?: string) {
  const parsed=timestamp(value);
  if(!Number.isFinite(parsed))return "未上报";
  return new Date(parsed).toLocaleString("zh-CN",{
    timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit",
    hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false,
  });
}

function elapsed(value?: string) {
  const parsed=timestamp(value);
  if(!Number.isFinite(parsed))return "未上报";
  const seconds=Math.max(0,Math.round((Date.now()-parsed)/1000));
  if(seconds<10)return "刚刚";
  if(seconds<60)return `${seconds} 秒前`;
  if(seconds<3600)return `${Math.floor(seconds/60)} 分钟前`;
  if(seconds<86400)return `${Math.floor(seconds/3600)} 小时前`;
  return `${Math.floor(seconds/86400)} 天前`;
}

function heartbeatStale(runtime?: WorkerRuntime) {
  const parsed=timestamp(runtime?.heartbeat);
  return !Number.isFinite(parsed)||Date.now()-parsed>HEARTBEAT_STALE_MS;
}

function connection(worker:boolean,runtime?:WorkerRuntime) {
  if(!worker)return {label:"未连接",tone:"off"};
  if(!runtime)return {label:"等待详情",tone:"warning"};
  if(!runtime.ready)return {label:"启动中",tone:"warning"};
  if(heartbeatStale(runtime))return {label:"心跳停滞",tone:"warning"};
  return {label:"运行中",tone:"online"};
}

function modeLabel(mode?:string) {
  return mode==="live"?"真实":mode==="dry-run"?"演练":"模式未知";
}

function feishuStatus(health?:PollHealth) {
  if(!health)return {label:"未上报",tone:"off"};
  if(health.status==="healthy")return {label:"正常",tone:"online"};
  if(health.status==="error")return {label:`失败 ${health.consecutiveFailures} 轮`,tone:"error"};
  return {label:"确认中",tone:"warning"};
}

function errorPreview(value:string) {
  const line=value.split(/\r?\n/,1)[0];
  return line.length>160?`${line.slice(0,160)}…`:line;
}

function unresolvedLegacyError(runtime?:WorkerRuntime) {
  if(!runtime?.lastError||runtime.activeErrors&&Object.keys(runtime.activeErrors).length)return false;
  const errorAt=timestamp(runtime.lastErrorAt);
  const resolvedAt=timestamp(runtime.lastErrorResolvedAt);
  if(Number.isFinite(resolvedAt)&&(!Number.isFinite(errorAt)||resolvedAt>=errorAt))return false;
  if(!Number.isFinite(errorAt))return true;
  return Date.now()-errorAt<LEGACY_ERROR_FRESH_MS;
}

function runtimeIssues({requestError,loaded,worker,runtime}:SystemAlertModalProps) {
  const issues:Issue[]=[];
  if(requestError)issues.push({
    key:"request",severity:"error",title:"服务状态读取失败",meta:"页面每 10 秒自动重试",
    summary:errorPreview(requestError),
  });
  if(loaded&&!worker)issues.push({
    key:"worker",severity:"warning",title:"后台 worker 未连接",
    message:"API 仍可查看历史数据，但消息轮询、PR 处理和报告任务不会执行。需要恢复时执行 npm run worker:start。",
  });
  if(worker&&runtime&&!runtime.ready)issues.push({
    key:"starting",severity:"warning",title:"后台仍在启动",
    message:"worker 已持有运行租约，但尚未完成初始化。请稍后刷新状态。",
  });
  if(worker&&runtime&&runtime.ready&&heartbeatStale(runtime))issues.push({
    key:"heartbeat",severity:"error",title:"后台心跳已停滞",
    meta:`最近心跳 ${elapsed(runtime.heartbeat)} ${SEPARATOR} ${date(runtime.heartbeat)}`,
    message:"worker 仍可能持有租约，但任务进度没有持续上报。请检查启动终端和 worker 日志。",
  });
  if(runtime?.feishu?.status==="error")issues.push({
    key:"feishu",severity:"error",title:`飞书读取失败 · 连续 ${runtime.feishu.consecutiveFailures} 轮`,
    meta:`最近失败 ${date(runtime.feishu.lastErrorAt)} ${SEPARATOR} 最近成功 ${date(runtime.feishu.lastSuccessAt)}`,
    summary:errorPreview(runtime.feishu.lastError||"未提供错误详情"),
    detail:runtime.feishu.lastError,
  });
  for(const [scope,error] of Object.entries(runtime?.activeErrors??{}))issues.push({
    key:`runtime-${scope}`,severity:"error",title:`${errorLabels[scope]??"后台任务"}异常`,
    meta:`最近失败 ${date(error.at)} ${SEPARATOR} 等待下一次成功执行`,
    summary:errorPreview(error.message),detail:error.message,
  });
  if(unresolvedLegacyError(runtime)&&runtime?.lastError)issues.push({
    key:"runtime-error",severity:"error",title:"后台任务异常",
    meta:`最近失败 ${date(runtime.lastErrorAt)} ${SEPARATOR} 等待任务恢复`,
    summary:errorPreview(runtime.lastError),detail:runtime.lastError,
  });
  return issues;
}

function issueFingerprint(issues:Issue[]) {
  return issues.map(issue=>`${issue.key}:${issue.title}:${issue.detail??issue.summary??""}`).join("|");
}

export function RuntimeSummary({worker,paused,runtime}:RuntimeSummaryProps){
  const state=connection(worker,runtime);
  const feishu=feishuStatus(runtime?.feishu);
  const notification=runtime?.sendFeishu===undefined?"未上报":runtime.sendFeishu?"开启":"关闭";
  const details=[
    `状态：${state.label}`,
    `模式：${runtime?.mode==="live"?"真实 Approve":runtime?.mode==="dry-run"?"演练":"未知"}`,
    `暂停：${paused?"是":"否"}`,
    `执行账号：${runtime?.login?`@${runtime.login}`:"未上报"}`,
    `心跳：${date(runtime?.heartbeat)}`,
    `飞书：${feishu.label}${runtime?.feishu?.lastSuccessAt?`，最近成功 ${date(runtime.feishu.lastSuccessAt)}`:""}`,
    `通知：${notification}`,
    `PID：${runtime?.pid??"未上报"}`,
    `启动：${date(runtime?.startedAt)}`,
  ].join("\n");
  return <section className="runtime-summary" aria-label="后台运行详情" title={details}>
    <span className={`dot ${state.tone==="online"?"online":""} ${state.tone==="warning"?"warning":""} ${state.tone==="error"?"error":""}`} aria-hidden="true"/>
    <strong className={`tone-${state.tone}`}>{state.label}</strong>
    <span className="runtime-item">{modeLabel(runtime?.mode)}</span>
    {paused&&<span className="runtime-item tone-warning">已暂停</span>}
    <span className="runtime-item">{runtime?.login?`@${runtime.login}`:"账号未上报"}</span>
    <span className={`runtime-item ${heartbeatStale(runtime)?"tone-warning":"tone-online"}`}>心跳 {elapsed(runtime?.heartbeat)}</span>
    <span className={`runtime-item tone-${feishu.tone}`}>飞书 {feishu.label}</span>
    <span className="runtime-item">通知 {notification}</span>
    <span className="runtime-item">PID {runtime?.pid??"—"}</span>
  </section>;
}

export function SystemAlertModal(props:SystemAlertModalProps){
  const issues=runtimeIssues(props);
  const fingerprint=issueFingerprint(issues);
  const [dismissed,setDismissed]=useState("");
  const latestFingerprint=useRef(fingerprint);
  const closeButton=useRef<HTMLButtonElement>(null);

  useEffect(()=>{
    if(!fingerprint){
      latestFingerprint.current="";
      setDismissed("");
      return;
    }
    if(fingerprint!==latestFingerprint.current){
      latestFingerprint.current=fingerprint;
      setDismissed("");
    }
  },[fingerprint]);

  const open=issues.length>0&&dismissed!==fingerprint;

  useEffect(()=>{
    if(!open)return;
    const previousOverflow=document.body.style.overflow;
    document.body.style.overflow="hidden";
    closeButton.current?.focus();
    const onKey=(event:KeyboardEvent)=>{
      if(event.key==="Escape")setDismissed(fingerprint);
    };
    document.addEventListener("keydown",onKey);
    return()=>{
      document.body.style.overflow=previousOverflow;
      document.removeEventListener("keydown",onKey);
    };
  },[open,fingerprint]);

  if(!open)return null;
  const close=()=>setDismissed(fingerprint);
  return <div className="alert-modal-backdrop" role="presentation"
    onMouseDown={event=>{if(event.target===event.currentTarget)close();}}>
    <section className="alert-modal" role="dialog" aria-modal="true" aria-labelledby="alert-modal-title">
      <header className="alert-modal-header">
        <div>
          <span className="alert-modal-eyebrow">SYSTEM ALERT</span>
          <h2 id="alert-modal-title">系统异常</h2>
          <p>{issues.length} 项需要关注，恢复后会自动关闭。</p>
        </div>
        <button ref={closeButton} className="secondary alert-modal-close" onClick={close} aria-label="暂时关闭异常弹窗">暂时关闭</button>
      </header>
      <div className="alert-modal-list">
        {issues.map(issue=><article key={issue.key} className={`alert-modal-item ${issue.severity}`}>
          <div className="alert-modal-title">
            <span className="system-alert-mark" aria-hidden="true">!</span>
            <div><strong>{issue.title}</strong>{issue.meta&&<span>{issue.meta}</span>}</div>
          </div>
          {issue.summary&&<p className="alert-modal-message">{issue.summary}</p>}
          {issue.message&&<p>{issue.message}</p>}
          {issue.detail&&issue.detail!==issue.summary&&
            <details><summary>查看完整异常</summary><pre>{issue.detail}</pre></details>}
        </article>)}
      </div>
      <footer className="alert-modal-footer">异常未恢复时会继续保留；检测到全部恢复后自动关闭。</footer>
    </section>
  </div>;
}
