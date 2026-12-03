import React,{useEffect,useState} from "react";

type Entry={id:string;key:string;status:string;target_chat_id:string|null;error:string;check_attempts:number;next_check_at:string|null;created_at:string};
export function NotificationReview({api}:{api:(path:string)=>Promise<any>}) {
  const [before,setBefore]=useState<string>(),[previous,setPrevious]=useState<(string|undefined)[]>([]);
  const [items,setItems]=useState<Entry[]>([]),[next,setNext]=useState<string|null>(null),[error,setError]=useState(""),[revision,setRevision]=useState(0);
  useEffect(()=>{let live=true;
    void api(`notification-review?limit=25${before?`&before=${encodeURIComponent(before)}`:""}`).then(result=>{
      if(live){setItems(result.items);setNext(result.nextBefore);setError("");}
    }).catch(e=>{if(live)setError((e as Error).message);});
    return()=>{live=false;};
  },[api,before,revision]);
  return <article><h3>通知结果待核对</h3>
    <p className="muted">发送结果未知时不会自动重发。请使用标识在原目标会话核对；达到核对上限的记录需要人工处理。</p>
    <button className="secondary" onClick={()=>setRevision(v=>v+1)}>刷新核对状态</button>
    {error&&<p className="req-error" role="alert">{error}</p>}
    {!items.length&&!error&&<p className="muted">当前页面没有待核对通知。</p>}
    {items.map(item=><details key={item.id}><summary>#{item.id} · {item.status==="manual_review"?"需人工核对":"结果未知"} · {item.key}</summary>
      <p>原目标：{item.target_chat_id??"未知"}；已核对 {item.check_attempts} 次。{item.error}</p>
      {item.next_check_at&&<p>下次核对：{new Date(item.next_check_at).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"})}</p>}
    </details>)}
    <div className="pagination"><button className="secondary" disabled={!previous.length} onClick={()=>{setBefore(previous.at(-1));setPrevious(v=>v.slice(0,-1));}}>上一页</button>
      <button className="secondary" disabled={!next} onClick={()=>{setPrevious(v=>[...v,before]);setBefore(next??undefined);}}>下一页</button></div>
  </article>;
}
