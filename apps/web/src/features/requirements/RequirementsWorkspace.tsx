import React,{forwardRef,useCallback,useEffect,useImperativeHandle,useRef,useState} from "react";
import {requirementApi} from "./api.js";
import {buildDraftPatch,formContentKeys,hasUnsavedRequirementChanges,toDraft,type Draft} from "./editor.js";
import {RequirementHistory} from "./RequirementHistory.js";
import type {RequirementMode,RequirementSection} from "./RequirementsNavigation.js";
import type {Requirement,RequirementContent,RequirementStatus} from "../../../../../packages/contracts/src/requirements.js";

type Proposal={id:string;kind:string;requirement_id?:string;requirementId?:string;base_version?:number;state:string;
  current_content?:RequirementContent;data:{fields:RequirementContent;evidence?:string;candidateIds?:string[];candidateVersions?:Record<string,number>;candidateTitles?:Record<string,string>;reason?:string;
   deferredSuggestions?:{fields:RequirementContent;reason:string}[]}};
type Detail={requirement:Requirement;sources:{id:string;text:string;created_at:string}[];
  events:{id:string;kind:string;actor:string;version:number;changes:unknown;created_at:string}[];proposals:Proposal[];
  analyses:{id:string;kind:string;asOf:string;stale:boolean;createdAt:string;facts?:{status:string;dueOn:string|null;overdue:boolean;progress:string;blocker:string};result:{summary:string;findings:{type:string;text:string;citations:{source:string;id:string;quote:string}[]}[];gaps:string[]}}[];
  runs:{id:string;kind:string;status:string;error:string}[]};
type InputResult={input:{id:string;text:string;created_at:string};runs:{id:string;status:string;error:string;result?:{items:{fragmentId:string;kind:string;requirementId?:string}[]}}[];
  links:{fragment_id:string;requirement_id:string;title:string;evidence:string}[];proposals:Proposal[]};
type InputRow={id:string;preview:string;status:string;created_at:string};
const statusLabels:Record<string,string>={clarify:"待澄清",todo:"待开始",doing:"进行中",done:"已完成",cancelled:"已取消"};
const runLabels:Record<string,string>={queued:"等待处理",running:"AI 处理中",succeeded:"整理成功",failed:"处理失败",waiting_configuration:"等待模型配置"};
const contentLabels:Record<keyof RequirementContent,string>={title:"标题",background:"背景",goal:"目标",description:"具体要求",inScope:"包含范围",outOfScope:"不包含范围",acceptance:"验收标准",project:"项目",tags:"标签"};
const empty=():Draft=>({content:{},status:"todo",priority:"",dueOn:"",progress:"",blocker:""});
const display=(v:unknown)=>Array.isArray(v)?v.join("、"):typeof v==="string"?v:JSON.stringify(v??"");
const date=(s:string|null|undefined)=>s?new Date(s).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"}):"—";

export type RequirementsWorkspaceHandle={
 navigate:(section:RequirementSection)=>boolean;
 confirmLeave:()=>boolean;
};
type RequirementsWorkspaceProps={token:string;modelEnabled:boolean;worker:boolean;mode:RequirementMode;
  onModeChange:(mode:RequirementMode)=>void;
  runtime?:{ready:boolean;heartbeat?:string;activeErrors?:Record<string,string>}};

export const RequirementsWorkspace=forwardRef<RequirementsWorkspaceHandle,RequirementsWorkspaceProps>(function RequirementsWorkspace(
  {token,modelEnabled,worker,runtime,mode,onModeChange},ref) {
 const [items,setItems]=useState<Requirement[]>([]),[total,setTotal]=useState(0),[page,setPage]=useState(1);
 const [filters,setFilters]=useState({q:"",status:"",project:"",tag:"",priority:""}),[query,setQuery]=useState(filters);
 const [inputs,setInputs]=useState<InputRow[]>([]),[input,setInput]=useState<InputResult>(),[detail,setDetail]=useState<Detail>();
 const [selected,setSelected]=useState<string>(),[inputId,setInputId]=useState<string>();
 const [draft,setDraft]=useState<Draft>(empty);
 const [editBase,setEditBase]=useState<Requirement>();
 const [inputCursor,setInputCursor]=useState<string>(),[inputPrev,setInputPrev]=useState<(string|undefined)[]>([]),[inputNext,setInputNext]=useState<string|null>(null);
 const [materialFilters,setMaterialFilters]=useState({q:"",status:""}),[materialQuery,setMaterialQuery]=useState(materialFilters);
 const [proposalCursor,setProposalCursor]=useState<string>(),[proposalPrev,setProposalPrev]=useState<(string|undefined)[]>([]),[proposalNext,setProposalNext]=useState<string|null>(null);
 const [historyOpen,setHistoryOpen]=useState(false);
 const [material,setMaterial]=useState(""),[project,setProject]=useState(""),[error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
 const [refreshError,setRefreshError]=useState(""),[refreshVersion,setRefreshVersion]=useState(0);
 const busyRef=useRef(false),refreshSeq=useRef(0),navigationSeq=useRef(0),mounted=useRef(true);
 const dirty=hasUnsavedRequirementChanges(mode,draft,editBase,material,project);
 const confirmLeave=()=>!dirty||window.confirm("当前有未保存的内容，离开后将丢失。确定离开吗？");
 const discardCurrentInput=()=>{if(mode==="input"||mode==="detail"){setMaterial("");setProject("");}};
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;navigationSeq.current++;};},[]);
 useEffect(()=>{
  if(!dirty)return;
  const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue="";};
  window.addEventListener("beforeunload",warn);
  return()=>window.removeEventListener("beforeunload",warn);
 },[dirty]);
 const setMode=(value:RequirementMode)=>{if(mounted.current)onModeChange(value);};
 useImperativeHandle(ref,()=>({navigate(section) {
  if(section===mode)return true;
  if(!confirmLeave())return false;
  discardCurrentInput();
  navigationSeq.current++;
  setSelected(undefined);setInputId(undefined);setEditBase(undefined);
  if(section==="create")setDraft(empty());
  if(section==="input")setInput(undefined);
  setMode(section);
  return true;
 },confirmLeave}));
 const api=useCallback((path:string,method:"GET"|"POST"|"PATCH"="GET",body?:Record<string,unknown>)=>requirementApi(token,path,method,body),[token]);
 const refresh=useCallback(async()=>{
  const sequence=++refreshSeq.current;
  const params=new URLSearchParams({...query,page:String(page),limit:"25"});
  const materialParams=new URLSearchParams({...materialQuery,limit:"25",...(inputCursor?{cursor:inputCursor}:{})});
  const [list,recent]=await Promise.all([api(`requirements?${params}`),api(`requirement-inputs?${materialParams}`)]);
  if(sequence!==refreshSeq.current)return;
  setItems(list.items);setTotal(list.total);setInputs(recent.items);setInputNext(recent.nextCursor);
  const owner=inputId?{inputId}:selected?{requirementId:selected}:undefined;
  if(owner) {
   const proposalParams=new URLSearchParams({state:"pending",limit:"25",...(proposalCursor?{cursor:proposalCursor}:{})});
   if(inputId)proposalParams.set("inputId",inputId);else if(selected)proposalParams.set("requirementId",selected);
   const [record,proposals]=await Promise.all([api(inputId?`requirement-inputs/${inputId}`:`requirements/${selected}`),
    api(`requirement-proposals?${proposalParams}`)]);
   if(sequence!==refreshSeq.current)return;
   setProposalNext(proposals.nextCursor);
   if(inputId)setInput({...record,proposals:proposals.items});else setDetail({...record,proposals:proposals.items});
  }
 },[api,query,page,selected,inputId,inputCursor,materialQuery,proposalCursor]);
 useEffect(()=>{let alive=true;const load=async()=>{try{await refresh();if(alive)setRefreshError("");}catch(e){if(alive)setRefreshError(`数据刷新失败：${(e as Error).message}；已保存的操作不会重复执行。`);}};
   void load();const timer=setInterval(()=>void load(),5000);return()=>{alive=false;refreshSeq.current++;clearInterval(timer);};},[refresh,refreshVersion]);
 async function perform(task:()=>Promise<void|"navigated">,message?:string) {
  if(busyRef.current)return;
  const navigation=navigationSeq.current;
  busyRef.current=true;setBusy(true);setError("");setNotice("");
  try {
   const result=await task();
   if(!mounted.current)return;
   if(navigation!==navigationSeq.current && result!=="navigated") {
    setRefreshVersion(value=>value+1);
    if(message)setNotice(message);
    return;
   }
   const currentNavigation=navigationSeq.current;
   try {await refresh();if(mounted.current&&currentNavigation===navigationSeq.current&&message)setNotice(message);}
   catch(e){if(mounted.current&&currentNavigation===navigationSeq.current)setNotice(`${message??"操作已完成"} 但刷新失败：${(e as Error).message}；请稍后刷新，勿重复提交。`);}
  } catch(e){if(mounted.current)setError((e as Error).message);}
  finally{busyRef.current=false;if(mounted.current)setBusy(false);}
 }
 function resetProposals(){setProposalCursor(undefined);setProposalPrev([]);setProposalNext(null);}
 async function openDetail(id:string) {if(!confirmLeave())return;discardCurrentInput();const sequence=++navigationSeq.current;resetProposals();setSelected(id);setInputId(undefined);setDetail(undefined);setEditBase(undefined);setMode("detail");try{const result=await api(`requirements/${id}`);if(sequence===navigationSeq.current){setDetail(result);edit(result.requirement);}}catch(e){if(sequence===navigationSeq.current)setError((e as Error).message);}}
 async function openInput(id:string) {if(!confirmLeave())return;discardCurrentInput();const sequence=++navigationSeq.current;resetProposals();setSelected(undefined);setInputId(id);setEditBase(undefined);setMode("input");try{const result=await api(`requirement-inputs/${id}`);if(sequence===navigationSeq.current)setInput(result);}catch(e){if(sequence===navigationSeq.current)setError((e as Error).message);}}
 function edit(r:Requirement) {setEditBase(structuredClone(r));setDraft(toDraft(r));setMode("detail");}
 async function submitMaterial(targetId?:string) {
  if(targetId&&editBase&&Object.keys(buildDraftPatch(editBase,draft)).length>1&&
   !window.confirm("需求修改尚未保存。保存材料后将离开详情，未保存的修改会丢失。确定继续吗？"))return;
  const navigation=navigationSeq.current;
  await perform(async()=>{const result=await api("requirement-inputs","POST",{text:material,...(!targetId&&project.trim()?{project:project.trim()}:{}),...(targetId?{targetId}:{})});
   if(!mounted.current||navigation!==navigationSeq.current)return;
   navigationSeq.current++;setMaterial("");setProject("");resetProposals();setSelected(undefined);setEditBase(undefined);setInput(undefined);setInputId(result.inputId);setMode("input");
   return "navigated";},"材料已保存；处理状态与需求完成状态互不影响。");
 }
 function proposalButtons(p:Proposal) {
  const candidates=p.data.candidateIds??[];
  const resolve=(action:string,targetId?:string,title?:string)=>void perform(async()=>{
   await api(`requirement-proposals/${p.id}/resolve`,"POST",{action,...(targetId?{targetId,expectedVersion:p.data.candidateVersions?.[targetId]}:{}),
     ...(action==="accept"?{expectedVersion:p.base_version}:{}),...(title?{title}:{})});
  },"建议已处理。若其他建议基于旧版本，请重新整理。");
  return <div className="req-proposal" key={p.id}>
   <strong>{p.kind==="content"?"内容调整建议":"待确认关联"}</strong>
   {Object.entries(p.data.fields??{}).map(([key,value])=><p key={key}>{contentLabels[key as keyof RequirementContent]??key}：
    {p.kind==="content"&&p.current_content&&<>当前 {display(p.current_content[key as keyof RequirementContent])||"（空）"} → </>}{display(value)}</p>)}
   {p.kind!=="content"&&p.data.deferredSuggestions?.map((suggestion,i)=><div key={i}>
    {Object.entries(suggestion.fields).map(([key,value])=><p key={key}>待单独确认 · {contentLabels[key as keyof RequirementContent]??key}：{display(value)}</p>)}
    {suggestion.reason&&<p className="muted">{suggestion.reason}</p>}
   </div>)}
   {p.data.evidence&&<p className="muted">材料依据：{p.data.evidence}</p>}{p.data.reason&&<p className="muted">建议原因：{p.data.reason}</p>}
   {p.kind!=="content"&&!candidates.length&&!p.data.fields?.title&&<p className="muted">缺少目标或标题；可补充标题后确认新建，建议会单独保留。</p>}
   {p.state==="pending"&&<div className="buttons">
    {p.kind==="content"&&<button disabled={busy} onClick={()=>resolve("accept")}>确认采纳内容修改</button>}
    {p.kind!=="content"&&candidates.map(id=><button className="secondary" disabled={busy} key={id} onClick={()=>resolve("link",id)}>仅关联 #{id} {p.data.candidateTitles?.[id]}</button>)}
    {p.kind!=="content"&&p.data.fields?.title&&<button className="secondary" disabled={busy} onClick={()=>resolve("create")}>确认新建并采用上述内容</button>}
    {p.kind!=="content"&&!p.data.fields?.title&&<button className="secondary" disabled={busy} onClick={()=>{
     const title=window.prompt("材料缺少标题，请填写要新建的事项标题：","");if(title===null)return;
     if(!title.trim()){setError("标题不能为空。");return;}resolve("create",undefined,title.trim());
    }}>补充标题并确认新建</button>}
    <button className="secondary" disabled={busy} onClick={()=>resolve("reject")}>忽略</button>
   </div>}
  </div>;
 }
 const proposalPaging=()=> <div className="pagination">
  <button className="secondary" disabled={busy||!proposalPrev.length} onClick={()=>{setProposalCursor(proposalPrev.at(-1));setProposalPrev(v=>v.slice(0,-1));}}>上一页</button>
  <span>待确认建议</span><button className="secondary" disabled={busy||!proposalNext} onClick={()=>{setProposalPrev(v=>[...v,proposalCursor]);setProposalCursor(proposalNext??undefined);}}>下一页</button>
 </div>;
 const editor=(creating:boolean)=>{
  const original=detail?.requirement;
  const setContent=(key:keyof RequirementContent,value:string)=>setDraft(d=>({...d,content:{...d.content,[key]:key==="tags"?value.split(/[,，]/).map(v=>v.trim()).filter(Boolean):value}}));
  return <form key={creating?"new":original?.id} className="req-editor" onSubmit={e=>{e.preventDefault();const navigation=navigationSeq.current;void perform(async()=>{
    if(creating) {
      const content=Object.fromEntries(Object.entries(draft.content).filter(([,v])=>Array.isArray(v)?v.length:!!v));
      const result=await api("requirements","POST",{content,priority:draft.priority||null,dueOn:draft.dueOn||null,progress:draft.progress,blocker:draft.blocker});
      if(!mounted.current||navigation!==navigationSeq.current)return;
      navigationSeq.current++;setSelected(result.requirement.id);setDetail({requirement:result.requirement,sources:[],events:[],proposals:[],analyses:[],runs:[]});edit(result.requirement);
      return "navigated";
    } else if(original && editBase && editBase.id===original.id) {
      const patch=buildDraftPatch(editBase,draft);
      if(Object.keys(patch).length===1)throw new Error("没有需要保存的修改。");
      const result=await api(`requirements/${editBase.id}`,"PATCH",patch);
      if(!mounted.current||navigation!==navigationSeq.current)return;
      edit(result.requirement);
    } else throw new Error("需求详情仍在加载，请稍后再试。");
  },"已保存人工修改。")}}>
   {!creating&&editBase&&original&&original.version>editBase.version&&<div className="req-error" role="alert">
    需求已更新至版本 {original.version}；当前草稿基于版本 {editBase.version}，保存时会检查冲突。
    <button type="button" className="secondary" disabled={busy} onClick={()=>edit(original)}>放弃草稿并加载最新版本</button>
   </div>}
   <fieldset disabled={busy||(!creating&&(!editBase||editBase.id!==original?.id))} className="req-editor-fields">
   <div className="req-grid">{formContentKeys.map(key=><label key={key}>{contentLabels[key]}
    {key==="tags"?<input key={`${creating?"new":editBase?.id}:${editBase?.version??0}`} defaultValue={(draft.content.tags??[]).join(", ")} onChange={e=>setContent(key,e.target.value)} placeholder="逗号分隔"/>:
      key==="title"||key==="project"?<input required={key==="title"} maxLength={key==="title"?300:undefined} value={String(draft.content[key]??"")} onChange={e=>setContent(key,e.target.value)}/>:
      <textarea rows={3} value={String(draft.content[key]??"")} onChange={e=>setContent(key,e.target.value)}/>}
      {!creating&&editBase?.fieldSources?.[key]&&<small className="req-field-source">{editBase.fieldSources[key].type==="human"?"人工确认":`模型标记：${editBase.fieldSources[key].basis==="explicit"?"原文要求":"依据材料归纳"} · ${editBase.fieldSources[key].evidence??""}`}</small>}</label>)}</div>
   <div className="req-grid req-management">
    {!creating&&<label>状态<select value={draft.status} disabled={original?.status==="done"} onChange={e=>setDraft(d=>({...d,status:e.target.value as RequirementStatus}))}>
      {original?.status==="done"&&<option value="done">已完成</option>}{["clarify","todo","doing","cancelled"].map(s=><option value={s} key={s}>{statusLabels[s]}</option>)}</select></label>}
    <label>优先级<select value={draft.priority} onChange={e=>setDraft(d=>({...d,priority:e.target.value}))}><option value="">未设置</option>{[["low","低"],["medium","中"],["high","高"],["urgent","紧急"]].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
    <label>截止日期<input type="date" value={draft.dueOn} onChange={e=>setDraft(d=>({...d,dueOn:e.target.value}))}/></label>
    <label>最新进展<textarea rows={3} value={draft.progress} onChange={e=>setDraft(d=>({...d,progress:e.target.value}))}/></label>
    <label>阻塞<textarea rows={3} value={draft.blocker} onChange={e=>setDraft(d=>({...d,blocker:e.target.value}))}/></label>
   </div><button disabled={busy}>{creating?"创建需求":"保存人工修改"}</button></fieldset>
  </form>;
 };
 const workerLabel=!worker?"未运行":!runtime?.ready?"启动中":!runtime.heartbeat||Date.now()-Date.parse(runtime.heartbeat)>90_000?"心跳异常":"运行中";
 return <section className="requirements-workspace">
  <p className="muted">人工维护状态与进展；AI 只整理内容和提供分析。需求后台：{workerLabel} · 模型：{modelEnabled?"已启用":"未启用"}</p>
  {worker&&Object.entries(runtime?.activeErrors??{}).map(([scope,message])=><div className="req-error" role="alert" key={scope}>后台 {scope}：{message}</div>)}
  {error&&<div className="req-error" role="alert">{error}</div>}{refreshError&&<div className="req-error" role="alert">{refreshError}</div>}{notice&&<div className="notice" role="status">{notice}</div>}
  {mode==="list"&&<>
   <form className="req-filters" onSubmit={e=>{e.preventDefault();setPage(1);setQuery(filters);}}>
    <input aria-label="搜索需求" placeholder="搜索标题、内容或编号" value={filters.q} onChange={e=>setFilters({...filters,q:e.target.value})}/>
    <select aria-label="状态" value={filters.status} onChange={e=>setFilters({...filters,status:e.target.value})}><option value="">全部状态</option>{Object.entries(statusLabels).map(([v,l])=><option value={v} key={v}>{l}</option>)}</select>
    <input aria-label="项目" placeholder="项目" value={filters.project} onChange={e=>setFilters({...filters,project:e.target.value})}/>
    <input aria-label="标签" placeholder="标签" value={filters.tag} onChange={e=>setFilters({...filters,tag:e.target.value})}/>
    <select aria-label="优先级" value={filters.priority} onChange={e=>setFilters({...filters,priority:e.target.value})}><option value="">全部优先级</option>{[["low","低"],["medium","中"],["high","高"],["urgent","紧急"]].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select><button>筛选</button>
   </form>
   <div className="req-list">{items.length?items.map(r=><button className="req-row" key={r.id} onClick={()=>{void openDetail(r.id);}}><span><strong>#{r.id} {r.content.title}</strong><small>{r.content.project||"未分类"} · {(r.content.tags??[]).join("、")||"无标签"}</small></span><span>{statusLabels[r.status]}</span><span>{r.dueOn||"无期限"}</span></button>):<p className="muted">暂无需求，可人工新增或录入材料。</p>}</div>
   <div className="pagination"><button className="secondary" disabled={page<=1} onClick={()=>setPage(p=>p-1)}>上一页</button><span>第 {page} 页，共 {total} 条</span><button className="secondary" disabled={page*25>=total} onClick={()=>setPage(p=>p+1)}>下一页</button></div>
   <article><h3>材料记录</h3><form className="req-filters" onSubmit={e=>{e.preventDefault();setInputCursor(undefined);setInputPrev([]);setMaterialQuery(materialFilters);}}>
    <input aria-label="搜索材料" placeholder="搜索材料内容" value={materialFilters.q} onChange={e=>setMaterialFilters({...materialFilters,q:e.target.value})}/>
    <select aria-label="材料处理状态" value={materialFilters.status} onChange={e=>setMaterialFilters({...materialFilters,status:e.target.value})}>
     <option value="">全部处理状态</option>{Object.entries(runLabels).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select><button>筛选材料</button></form>
    {inputs.length?inputs.map(i=><button className="req-input-row" key={i.id} onClick={()=>void openInput(i.id)}><span>{i.preview}</span><small>{runLabels[i.status]??i.status} · {date(i.created_at)}</small></button>):<p className="muted">暂无材料。</p>}
    <div className="pagination"><button className="secondary" disabled={!inputPrev.length} onClick={()=>{setInputCursor(inputPrev.at(-1));setInputPrev(v=>v.slice(0,-1));}}>上一页</button>
     <button className="secondary" disabled={!inputNext} onClick={()=>{setInputPrev(v=>[...v,inputCursor]);setInputCursor(inputNext??undefined);}}>下一页</button></div></article>
  </>}
  {mode==="create"&&<article><h2>人工新增需求</h2><p className="muted">新需求默认为待开始；无需启用模型。</p>{editor(true)}</article>}
  {mode==="detail"&&detail&&<>
   <article><div className="row"><h2>#{detail.requirement.id} {detail.requirement.content.title}</h2><span>{statusLabels[detail.requirement.status]} · 版本 {detail.requirement.version}</span></div>
    <p className="muted">添加时间：{date(detail.requirement.createdAt)} · 进展更新时间：{date(detail.requirement.progressUpdatedAt)} · 完成时间：{date(detail.requirement.completedAt)}</p>
    {editor(false)}<div className="buttons req-actions">
     {detail.requirement.status==="done"?<button className="secondary" disabled={busy} onClick={()=>{const note=window.prompt("重新打开说明（可选）","");if(note!==null)void perform(async()=>{await api(`requirements/${detail.requirement.id}/reopen`,"POST",{expectedVersion:detail.requirement.version,note});},"需求已重新打开，完成历史仍保留。");}}>重新打开</button>:
      <button disabled={busy||detail.requirement.status==="cancelled"} onClick={()=>{const note=window.prompt("确认由你标记完成。可填写说明：","");if(note!==null)void perform(async()=>{await api(`requirements/${detail.requirement.id}/complete`,"POST",{expectedVersion:detail.requirement.version,note});},"需求已由人工标记完成。");}}>标记完成</button>}
    </div>
   </article>
   <article><h3>追加材料</h3><p className="muted">材料会先保存；AI 不会修改状态、进度或期限。</p><textarea rows={5} maxLength={20000} value={material} onChange={e=>setMaterial(e.target.value)} placeholder="输入或粘贴补充材料"/>
    <button disabled={busy||!material.trim()} onClick={()=>void submitMaterial(detail.requirement.id)}>保存并整理</button></article>
   {(!!detail.proposals.length||!!proposalPrev.length)&&<article><h3>待确认建议</h3>{detail.proposals.map(proposalButtons)}{proposalPaging()}</article>}
   <article><h3>AI 分析</h3><div className="buttons">{(["content","progress"] as const).map(kind=><button disabled={busy||!modelEnabled} key={kind} onClick={()=>void perform(async()=>{await api(`requirements/${detail.requirement.id}/analyses`,"POST",{kind,expectedVersion:detail.requirement.version});},"分析已排队。")}>{kind==="content"?"重新分析需求":"分析人工进度"}</button>)}</div>
    {detail.runs.filter(r=>r.status!=="succeeded").slice(0,4).map(r=><p className="muted" key={r.id}>{r.kind==="progress"?"进度分析":"需求分析"}：{runLabels[r.status]??r.status}{r.error?` · ${r.error}`:""}</p>)}
    {detail.analyses.map(a=><div className="req-analysis" key={a.id}><strong>{a.kind==="content"?"需求分析":"进度分析"} {a.stale?"· 已过期":"· 当前"}</strong><small>判断日期 {a.asOf} · {date(a.createdAt)}</small>
     {a.kind==="progress"&&a.facts&&<p>分析时记录：{statusLabels[a.facts.status]??a.facts.status} · 截止 {a.facts.dueOn??"未知"} · {a.facts.overdue?"已逾期":"未判定逾期"}<br/>进展：{a.facts.progress||"缺少进展记录"}；阻塞：{a.facts.blocker||"未记录"}</p>}<p>{a.result.summary}</p>
     {a.result.findings.map((f,i)=><div key={i}><p>【{f.type==="fact"?"事实":f.type==="inference"?"推断":"建议"}】{f.text}</p>{f.citations.map((c,j)=><blockquote key={j}>{c.source} #{c.id}：{c.quote}</blockquote>)}</div>)}
     {!!a.result.gaps.length&&<p>信息缺口：{a.result.gaps.join("；")}</p>}</div>)}
    {!detail.analyses.length&&<p className="muted">暂无分析。分析只反映快照，不会修改需求。</p>}</article>
   <article><h3>来源与历史</h3><button type="button" className="secondary" onClick={()=>setHistoryOpen(v=>!v)}>
    {historyOpen?"收起完整历史":"查看完整历史（分页）"}</button>
    {historyOpen&&<RequirementHistory key={detail.requirement.id} token={token} id={detail.requirement.id}/>}</article>
  </>}
  {mode==="input"&&<>
   <article><h2>录入需求材料</h2><p className="muted">单次最多 20,000 字符；原文保存后再整理，模型不可用时仍可稍后重试。</p>
    <textarea rows={7} maxLength={20000} value={material} onChange={e=>setMaterial(e.target.value)} placeholder="粘贴想法或需求说明"/>
    <label>指定项目（可选）<input value={project} maxLength={120} onChange={e=>setProject(e.target.value)}/></label>
    <button disabled={busy||!material.trim()} onClick={()=>void submitMaterial()}>保存材料并整理</button></article>
   {input&&<article><h3>材料处理结果</h3><p className="req-pre">{input.input.text}</p>
    {input.runs.map(r=><div key={r.id}><p>处理状态：{runLabels[r.status]??r.status} {r.error&&`· ${r.error}`}</p>
      {r.result?.items?.map(item=><p key={item.fragmentId}>{item.kind==="created"?"已新建":item.kind==="updated"?"已更新":item.kind==="linked"?"已关联":"待确认"} {item.requirementId&&<button className="req-link" onClick={()=>void openDetail(item.requirementId!)}>需求 #{item.requirementId}</button>}</p>)}</div>)}
    <button className="secondary" disabled={busy||input.runs.some(r=>["queued","running"].includes(r.status))} onClick={()=>void perform(async()=>{await api(`requirement-inputs/${input.input.id}/retry`,"POST",{});},"已创建重试；已整理材料不会自动重复建单。")}>重试／重新整理</button>
    {input.links.map(link=><p key={link.fragment_id}>已关联 <button className="req-link" onClick={()=>void openDetail(link.requirement_id)}>#{link.requirement_id} {link.title}</button> · {link.evidence}</p>)}
    {input.proposals.filter(p=>p.state==="pending").map(proposalButtons)}{(!!input.proposals.length||!!proposalPrev.length)&&proposalPaging()}</article>}
  </>}
 </section>;
});
