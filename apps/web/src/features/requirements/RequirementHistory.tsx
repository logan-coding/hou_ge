import React,{useEffect,useState} from "react";
import {requirementApi} from "./api.js";

type Kind="sources"|"events"|"analyses"|"runs";
const labels:Record<Kind,string>={sources:"来源材料",events:"修改历史",analyses:"分析历史",runs:"运行历史"};
const date=(s:string)=>s?new Date(s).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"}):"—";

export function RequirementHistory({token,id}:{token:string;id:string}) {
  const [kind,setKind]=useState<Kind>("sources"),[cursor,setCursor]=useState<string>(),[previous,setPrevious]=useState<(string|undefined)[]>([]);
  const [rows,setRows]=useState<any[]>([]),[next,setNext]=useState<string|null>(null),[error,setError]=useState(""),[loading,setLoading]=useState(false);
  useEffect(()=>{
    let live=true;setLoading(true);setError("");setRows([]);setNext(null);
    const params=new URLSearchParams({kind,limit:"25",...(cursor?{cursor}:{})});
    void requirementApi(token,`requirements/${id}/history?${params}`).then(result=>{
      if(live){setRows(result.items);setNext(result.nextCursor);}
    }).catch(e=>{if(live)setError((e as Error).message);}).finally(()=>{if(live)setLoading(false);});
    return()=>{live=false;};
  },[token,id,kind,cursor]);
  return <section aria-label="完整历史">
    <div className="buttons">{(Object.keys(labels) as Kind[]).map(k=><button type="button" key={k}
      className={k===kind?"":"secondary"} onClick={()=>{setKind(k);setCursor(undefined);setPrevious([]);}}>{labels[k]}</button>)}</div>
    {error&&<p className="req-error" role="alert">{error}</p>}
    {!rows.length&&!loading&&<p className="muted">暂无记录。</p>}
    {rows.map(row=><details key={row.id}>
      <summary>{kind==="sources"?`材料 · ${date(row.created_at)}`:kind==="events"?`版本 ${row.version} · ${row.kind} · ${date(row.created_at)}`:
        kind==="analyses"?`${row.kind==="content"?"需求":"进度"}分析 · ${row.stale?"已过期":"当前"} · ${date(row.createdAt)}`:
        `${row.kind} · ${row.status} · ${date(row.created_at)}`}</summary>
      {kind==="sources"?<p className="req-pre">{row.text}</p>:<pre>{JSON.stringify(kind==="events"?row.changes:kind==="analyses"?row.result:row,null,2)}</pre>}
    </details>)}
    <div className="pagination"><button className="secondary" disabled={loading||!previous.length}
      onClick={()=>{setCursor(previous.at(-1));setPrevious(v=>v.slice(0,-1));}}>上一页</button>
      <button className="secondary" disabled={loading||!next} onClick={()=>{setPrevious(v=>[...v,cursor]);setCursor(next??undefined);}}>下一页</button></div>
  </section>;
}
