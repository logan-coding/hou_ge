import React, {useCallback, useEffect, useRef, useState} from "react";

type Author={author_id:string|null;author_login:string|null;author_avatar_url:string|null;count:number};
type Stats={from:string;to:string;authors:Author[];total:number;historyDeleted:boolean};
type Cursor={owner:string;repo:string;number:number};
export type AuthorFilter={author:string;label:string;from:string;to:string};
type Props={api:(path:string,body?:unknown)=>Promise<any>;onSelect:(filter:AuthorFilter)=>void};
const today=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
function shift(date:string,days:number) {
  const value=new Date(`${date}T00:00:00Z`);value.setUTCDate(value.getUTCDate()+days);return value.toISOString().slice(0,10);
}

export function AuthorStats({api,onSelect}:Props){
  const [kind,setKind]=useState<"daily"|"weekly">("daily");
  const [anchor,setAnchor]=useState(today);
  const [stats,setStats]=useState<Stats>();
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(false);
  const [backfilling,setBackfilling]=useState(false);
  const [backfillStatus,setBackfillStatus]=useState("");
  const [cursor,setCursor]=useState<Cursor|null>(null);
  const requestId=useRef(0);
  const mounted=useRef(true);
  const load=useCallback(async()=>{
    const id=++requestId.current;setLoading(true);setStats(undefined);
    try {const result=await api(`pr-author-statistics?kind=${kind}&date=${anchor}`);if(id===requestId.current){setStats(result);setError("");}}
    catch(e){if(id===requestId.current)setError((e as Error).message);}
    finally{if(id===requestId.current)setLoading(false);}
  },[api,kind,anchor]);
  useEffect(()=>{void load();return()=>{requestId.current++;};},[load]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  async function backfill(){
    if(!window.confirm("将分批查询 GitHub，补全现有处理记录的 PR 创建者。继续？"))return;
    setBackfilling(true);setBackfillStatus("");let next=cursor,updated=0,unavailable=0;
    try {
      for(let i=0;i<20;i++){
        const result:{updated:number;unavailable:number;stopped:boolean;done:boolean;cursor:Cursor|null}=
          await api("pr-authors/backfill",{cursor:next});
        if(!mounted.current)return;
        updated+=result.updated;unavailable+=result.unavailable;next=result.cursor;setCursor(next);
        if(result.stopped){setBackfillStatus(`已补全 ${updated} 个，无法获取 ${unavailable} 个；查询中断，可稍后重试。`);await load();return;}
        if(result.done){setCursor(null);setBackfillStatus(`已补全 ${updated} 个，无法获取 ${unavailable} 个。`);await load();return;}
      }
      setBackfillStatus(`已补全 ${updated} 个，无法获取 ${unavailable} 个；可继续补全。`);await load();
    } catch(e){if(mounted.current){setBackfillStatus(`补全中断：${(e as Error).message}`);await load();}}
    finally{if(mounted.current)setBackfilling(false);}
  }
  const select=(author:Author)=>stats&&onSelect({author:author.author_id??"unknown",label:author.author_login??"未知",from:stats.from,to:stats.to});
  const chart=stats?.authors.slice(0,20)??[];
  const maximum=Math.max(1,...chart.map(a=>a.count));
  return <section aria-label="PR 创建者统计">
    <div className="stats-toolbar">
      <div className="period-switch" aria-label="统计周期">
        <button className={kind==="daily"?"active":""} aria-pressed={kind==="daily"} disabled={backfilling} onClick={()=>setKind("daily")}>日</button>
        <button className={kind==="weekly"?"active":""} aria-pressed={kind==="weekly"} disabled={backfilling} onClick={()=>setKind("weekly")}>周</button>
      </div>
      <button className="secondary" aria-label="上一周期" title="上一周期" disabled={backfilling} onClick={()=>setAnchor(shift(anchor,kind==="daily"?-1:-7))}>‹</button>
      <input type="date" aria-label="选择日期" value={anchor} disabled={backfilling} onChange={e=>{if(e.target.value)setAnchor(e.target.value);}}/>
      <button className="secondary" aria-label="下一周期" title="下一周期" disabled={backfilling} onClick={()=>setAnchor(shift(anchor,kind==="daily"?1:7))}>›</button>
      <button className="secondary backfill-button" disabled={backfilling} onClick={()=>void backfill()}>{backfilling?"补全中…":cursor?"继续补全历史":"补全历史作者"}</button>
    </div>
    {backfillStatus&&<div className="notice" role="status">{backfillStatus}</div>}
    {error&&<div className="alert" role="alert">统计加载失败：{error}</div>}
    {loading&&!stats&&<div className="empty">正在加载…</div>}
    {stats&&<>
      <div className="stats-summary"><div><strong>{stats.from===stats.to?stats.from:`${stats.from} 至 ${stats.to}`}</strong><span>上海时间 · 来源时间 · PR 去重</span></div><div><strong>{stats.total}</strong><span>个 PR</span></div></div>
      {stats.historyDeleted&&<p className="stats-note">部分历史已删除，统计仅覆盖现存记录。</p>}
      {stats.authors.some(author=>!author.author_id)&&<p className="stats-note">未知创建者可能没有处理记录或无法从 GitHub 获取。</p>}
      {!stats.total?<div className="empty">该周期暂无 PR。</div>:<>
        <div className="chart-scroll"><div className="author-chart" role="group" aria-label="PR 创建者数量">
          {chart.map(author=><button className="chart-item" key={author.author_id??"unknown"} onClick={()=>select(author)} aria-label={`${author.author_login??"未知"}：${author.count} 个 PR`}>
            <span className="chart-count">{author.count}</span><span className="bar-track"><span className="chart-bar" style={{height:`${Math.max(2,author.count/maximum*100)}%`}}/></span>
            {author.author_avatar_url?<img src={author.author_avatar_url} alt="" referrerPolicy="no-referrer" onError={e=>{e.currentTarget.style.visibility="hidden";}}/>:<span className="author-avatar">{(author.author_login??"?").slice(0,1).toUpperCase()}</span>}
            <span className="chart-name" title={author.author_login??"未知"}>{author.author_login??"未知"}</span>
          </button>)}
        </div></div>
        {stats.authors.length>20&&<p className="stats-note">图表展示前 20 位，下方为全部创建者。</p>}
        <div className="author-table"><div className="author-table-header"><span>创建者</span><span>PR 数</span></div>
          {stats.authors.map(author=><button key={author.author_id??"unknown"} className="author-table-row" onClick={()=>select(author)}><span>{author.author_login??"未知"}</span><strong>{author.count}</strong></button>)}
        </div>
      </>}
    </>}
  </section>;
}
