import React, {useCallback, useEffect, useRef, useState} from "react";
import type {AuthorFilter} from "./AuthorStats.js";

type Action={id:string;owner:string;repo:string;pr_number:number;head_sha:string;login:string;author_login:string|null;mode:string;status:string;reason:string;pr_state:string;title:string;review_id:string|null;processed_at:string};
type RecordItem={id:string;chat_id:string;message_id:string;sender_id:string;content:string;received_at:string;request_status:string|null;actions:Action[]};
type Result={items:RecordItem[];total:number;page:number;limit:number};
type Props={api:(path:string,body?:unknown)=>Promise<any>;act:(path:string,body:unknown)=>Promise<void>;busy:boolean;revision:number;authorFilter?:AuthorFilter};
const labels:Record<string,string>={approved:"已 Approve","already-approved":"已处理",skipped:"已跳过",failed:"失败",uncertain:"待核对",executing:"执行中","dry-run":"演练"};
const sourceLabels:Record<string,string>={identified:"尚无处理结果",ambiguous:"待确认",ignored:"未触发"};
const date=(s:string)=>new Date(s).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false});

export function Records({api,act,busy,revision,authorFilter}:Props){
  const [text,setText]=useState("");
  const [search,setSearch]=useState("");
  const [status,setStatus]=useState("");
  const [from,setFrom]=useState(authorFilter?.from??"");
  const [to,setTo]=useState(authorFilter?.to??"");
  const [author,setAuthor]=useState(authorFilter?.author??"");
  const [page,setPage]=useState(1);
  const [result,setResult]=useState<Result>();
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(false);
  const [expanded,setExpanded]=useState<string|null>(null);
  const requestId=useRef(0);
  const queryKey=useRef("");
  const load=useCallback(async()=>{
    const id=++requestId.current;
    const params=new URLSearchParams({q:search,status,page:String(page),limit:"25"});
    if(author)params.set("author",author);
    if(from)params.set("from",from);
    if(to)params.set("to",to);
    if(queryKey.current!==params.toString()){queryKey.current=params.toString();setResult(undefined);}
    setLoading(true);
    try {const data=await api(`pr-activity?${params}`);if(id===requestId.current){setResult(data);setError("");}}
    catch(e){if(id===requestId.current)setError((e as Error).message);}
    finally{if(id===requestId.current)setLoading(false);}
  },[api,search,status,from,to,page,revision,author]);
  useEffect(()=>{
    void load();const timer=setInterval(()=>void load(),10000);
    return()=>{clearInterval(timer);requestId.current++;};
  },[load]);
  const chooseStatus=(value:string)=>{setStatus(value);setPage(1);};
  const reset=()=>{setText("");setSearch("");setStatus("");setFrom("");setTo("");setAuthor("");setPage(1);};
  return <section aria-label="PR 记录">
    {author&&<div className="author-filter">创建者：{authorFilter?.label??author} <span>（显示包含该创建者 PR 的来源）</span></div>}
    <div className="status-tabs" aria-label="按状态筛选">
      {[["","全部"],["uncertain","待核对"],["failed","失败"],["no-action","无处理结果"]].map(([value,label])=>
        <button type="button" key={value} className={status===value?"active":""} aria-pressed={status===value} onClick={()=>chooseStatus(value)}>{label}</button>)}
    </div>
    <form className="record-filters" onSubmit={e=>{e.preventDefault();setPage(1);setSearch(text);}}>
      <label className="search-field"><span className="sr-only">搜索记录</span><input value={text} onChange={e=>setText(e.target.value)} placeholder="搜索仓库、PR 编号或结果"/></label>
      <button type="submit">搜索</button>
      <label><span className="sr-only">处理状态</span><select value={status} onChange={e=>chooseStatus(e.target.value)}>
        <option value="">全部状态</option><option value="no-action">无处理结果</option>{Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
      <label className="date-field"><span>来源日期</span><input type="date" aria-label="来源开始日期" value={from} max={to||undefined} onChange={e=>{setFrom(e.target.value);setPage(1);}}/></label>
      <label className="date-field"><span>至</span><input type="date" aria-label="来源结束日期" value={to} min={from||undefined} onChange={e=>{setTo(e.target.value);setPage(1);}}/></label>
      {(search||status||from||to||author)&&<button type="button" className="text-button" onClick={reset}>清除筛选</button>}
    </form>
    <div className="list-summary"><span>{result?`共 ${result.total} 条来源`:"记录"}{loading?" · 更新中":""}</span><button className="secondary" onClick={()=>void load()} disabled={loading}>刷新</button></div>
    {error&&<div role="alert" className="alert">更新失败：{error}{result?"。下方显示上次查询结果。":""}</div>}
    {!result&&!error&&<div className="empty">正在加载…</div>}
    {result&&!result.items.length&&<div className="empty">{search||status||from||to||author?"没有符合条件的记录。":"暂无记录。"}</div>}
    {result&&result.items.length>0&&<div className="record-list">
      <div className="activity-columns"><span>来源时间</span><span>PR / 标题</span><span>创建者</span><span>状态</span><span>操作</span></div>
      {result.items.map(item=><div className="activity" key={item.id}>
        {!item.actions.length&&<div className="activity-action">
          <time>{date(item.received_at)}</time>
          <div className="record-subject source">{item.content||"PR 链接已移除"}</div>
          <span className="activity-author">—</span>
          <span className="badge">{item.request_status?sourceLabels[item.request_status]??item.request_status:"待处理"}</span>
          <div className="record-actions"><button className="text-button" aria-expanded={expanded===item.id} onClick={()=>setExpanded(expanded===item.id?null:item.id)}>详情</button></div>
          {expanded===item.id&&<div className="activity-detail"><p className="source">{item.content||"PR 链接已移除"}</p><p className="metadata">群 {item.chat_id} · 消息 {item.message_id} · 发送者 {item.sender_id||"未知"}</p></div>}
        </div>}
        {item.actions.map(a=><div className="activity-action" key={a.id}>
          <time>{date(item.received_at)}</time>
          <div className="record-subject">
            <a className="record-link" href={`https://github.com/${a.owner}/${a.repo}/pull/${a.pr_number}`} target="_blank" rel="noreferrer">{a.owner}/{a.repo} #{a.pr_number} ↗</a>
            {a.title&&<strong title={a.title}>{a.title}</strong>}
          </div>
          <span className="activity-author" title={a.author_login||"未知"}>{a.author_login||"未知"}</span>
          <span className={`badge ${a.status}`}>{labels[a.status]??a.status}</span>
          <div className="record-actions">
            {["executing","uncertain"].includes(a.status)&&<button disabled={busy} onClick={()=>void act(`actions/${a.id}/reconcile`,{})}>核对结果</button>}
            {!["executing","uncertain","approved","already-approved"].includes(a.status)&&<button className="secondary" disabled={busy} onClick={()=>{if(window.confirm(`重新处理 ${a.owner}/${a.repo} #${a.pr_number}？将按当前运行模式执行。`))void act(`actions/${a.id}/retry`,{});}}>重试</button>}
            <button className="text-button" aria-expanded={expanded===`action:${a.id}`} onClick={()=>setExpanded(expanded===`action:${a.id}`?null:`action:${a.id}`)}>详情</button>
          </div>
          {expanded===`action:${a.id}`&&<div className="activity-detail">
            {a.title&&<p>{a.title}</p>}{a.reason&&<p>{a.reason}</p>}
            <p className="metadata">处理时间 {date(a.processed_at)} · {a.mode} · {a.login} · {a.head_sha?.slice(0,12)||"未读取版本"} · PR {a.pr_state||"未同步"}</p>
            <p className="source">{item.content||"PR 链接已移除"}</p>
            <p className="metadata">群 {item.chat_id} · 消息 {item.message_id} · 发送者 {item.sender_id||"未知"}</p>
            <div className="buttons">{a.review_id&&<a href={`https://github.com/${a.owner}/${a.repo}/pull/${a.pr_number}#pullrequestreview-${a.review_id}`} target="_blank" rel="noreferrer">查看批准记录 ↗</a>}
              <button className="secondary" disabled={busy} onClick={()=>{if(window.confirm(`确定排除 ${a.owner}/${a.repo} #${a.pr_number} 的后续处理？`))void act("exclusions",{owner:a.owner,repo:a.repo,number:a.pr_number,excluded:true});}}>排除此 PR</button></div>
          </div>}
        </div>)}
      </div>)}
    </div>}
    {result&&result.total>0&&<div className="pagination"><span>第 {page} 页</span><button className="secondary" disabled={page===1||loading} onClick={()=>setPage(page-1)}>上一页</button><button className="secondary" disabled={loading||page*result.limit>=result.total} onClick={()=>setPage(page+1)}>下一页</button></div>}
  </section>;
}
