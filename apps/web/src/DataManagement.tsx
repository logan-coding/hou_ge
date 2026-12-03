import React, {useState} from "react";

type Kind="sources"|"reports"|"notifications"|"outbox";
type Counts={sources:number;sourceGroups:number;requests:number;actions:number;reports:number;notifications:number;outbox:number};
type Preview={scope:{before:string;kinds:Kind[]};counts:Counts;protectedSources:number;batchLimit:number;expiresAt:string;token:string};
type Props={api:(path:string,body?:unknown)=>Promise<any>;workerRunning:boolean;onDeleted:()=>Promise<void>};
const categories:{kind:Kind;title:string;description:string}[]=[
  {kind:"sources",title:"已结束的 PR 历史",description:"关联删除来源链接、修订、识别结果、动作和已投递任务；保留少量来源去重标识。"},
  {kind:"reports",title:"周期报告",description:"删除报告正文和事实快照。删除 PR 历史不会同时删除报告。"},
  {kind:"notifications",title:"已发送通知正文",description:"清空正文与错误信息，保留发送状态和去重标识，防止重复发送。"},
  {kind:"outbox",title:"已投递任务记录",description:"删除已投递的调度记录，未投递任务保留。"}
];
const summaryLabels:[keyof Counts,string][]=[
  ["sources","来源修订"],["sourceGroups","来源消息"],["requests","识别记录"],["actions","PR 动作"],
  ["reports","周期报告"],["notifications","通知正文清空"],["outbox","已投递任务"]
];
function initialDate() {
  return new Date(Date.now()+8*3600_000-30*86400_000).toISOString().slice(0,10);
}
export function DataManagement({api,workerRunning,onDeleted}:Props) {
  const [before,setBefore]=useState(initialDate);
  const [kinds,setKinds]=useState<Kind[]>([]);
  const [preview,setPreview]=useState<Preview>();
  const [confirmation,setConfirmation]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  function invalidate() {setPreview(undefined);setConfirmation("");setError("");setNotice("");}
  async function loadPreview() {
    setBusy(true);invalidate();
    try {
      const result=await api("data/preview",{before:new Date(`${before}T00:00:00+08:00`).toISOString(),kinds});
      setPreview(result);
    } catch(error) {setError((error as Error).message);}
    finally {setBusy(false);}
  }
  async function remove() {
    if (!preview || confirmation!=="删除" || busy) return;
    setBusy(true);setError("");setNotice("");
    try {
      const result:{counts:Counts}=await api("data/delete",{token:preview.token,confirmation});
      setPreview(undefined);setConfirmation("");
      setNotice(`已删除来源修订 ${result.counts.sources} 条、识别记录 ${result.counts.requests} 条、PR 动作 ${result.counts.actions} 条、报告 ${result.counts.reports} 份、已投递任务 ${result.counts.outbox} 条；清空通知正文 ${result.counts.notifications} 条。`);
      await onDeleted();
    } catch(error) {
      setError((error as Error).message);setPreview(undefined);setConfirmation("");
    } finally {setBusy(false);}
  }
  const total=preview ? preview.counts.sources+preview.counts.requests+preview.counts.actions+
    preview.counts.reports+preview.counts.notifications+preview.counts.outbox : 0;
  return <section className="data-management" aria-label="手动数据删除">
    <article>
      <h3>手动删除历史数据</h3>
      <p>本页处理已结束的 PR 历史、周期报告、已发送通知正文和已投递任务记录；不会删除需求助理的需求、材料、历史或分析。</p>
      <p>业务历史仅在这里手动删除，不按日期自动清理。先选择范围、预览数量，再确认删除。</p>
      <div className="data-date">
        <label htmlFor="delete-before">删除此日期之前的数据（上海时间零点，不含当天）</label>
        <input id="delete-before" type="date" value={before} disabled={busy}
          max={new Date(Date.now()+8*3600_000).toISOString().slice(0,10)}
          onChange={event=>{setBefore(event.target.value);invalidate();}}/>
      </div>
      <fieldset className="data-categories" disabled={busy}>
        <legend>选择数据类别</legend>
        {categories.map(({kind,title,description})=><label key={kind}>
          <input type="checkbox" checked={kinds.includes(kind)} onChange={event=>{
            setKinds(current=>event.target.checked?[...current,kind]:current.filter(value=>value!==kind));invalidate();
          }}/>
          <span><strong>{title}</strong><small>{description}</small></span>
        </label>)}
      </fieldset>
      <p className="muted">会跳过活跃 PR、待处理、执行中、待核对和工作事项关联的来源。每次最多选择 500 条来源消息、500 份报告、500 条通知正文及 500 条任务记录；来源的关联记录一起删除。剩余数据需再次手动预览、确认。</p>
      <button disabled={busy||!before||!kinds.length} onClick={()=>void loadPreview()}>{busy?"处理中…":"预览删除范围"}</button>
    </article>
    {error&&<div className="alert" role="alert">{error}</div>}
    {notice&&<div className="notice" role="status">{notice}</div>}
    {preview&&<article>
      <h3>删除预览</h3>
      <p>截止时间：{new Date(preview.scope.before).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"})}（上海时间）。预览十分钟内有效，数据变化后需重新预览。</p>
      <div className="data-counts">{summaryLabels.map(([key,label])=><div key={key}><span>{label}</span><strong>{preview.counts[key]}</strong></div>)}</div>
      {kinds.includes("sources")&&<p>另有 {preview.protectedSources} 条较早的来源消息受保护，本次不删除。</p>}
      <p className="muted">配置、群读取游标、暂停和排除设置不删除。报告快照和备份可能仍包含历史内容；报告请单独选择。重新生成的统计仅覆盖现存明细。删除不会撤销 GitHub 上的批准或飞书已发送的消息。</p>
      <div className="alert">删除后无法从后台恢复，请先自行备份。执行前需停止 worker；仅暂停审批仍有后台任务运行。</div>
      {workerRunning&&<p role="status">worker 当前运行中，可以预览；停止后刷新页面，再确认删除。</p>}
      <div className="data-confirm">
        <label htmlFor="delete-confirmation">输入“删除”确认本次操作</label>
        <input id="delete-confirmation" autoComplete="off" value={confirmation} disabled={busy||!total}
          onChange={event=>setConfirmation(event.target.value)} placeholder="删除"/>
        <button className="danger" disabled={busy||workerRunning||!total||confirmation!=="删除"}
          onClick={()=>void remove()}>确认删除本次预览的数据</button>
      </div>
      {!total&&<p className="muted">当前范围内没有可删除的数据。</p>}
    </article>}
  </section>;
}
