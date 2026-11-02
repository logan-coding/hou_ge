import React, {Fragment, useState} from "react";

type Kind="daily"|"weekly"|"monthly";
export type Report={id:string;kind:string;start_at:string;end_at:string;created_at?:string;content:string;
  facts?:{requestMessages?:number;uniquePrs?:number;approvedActions?:number}|null};
type Props={reports:Report[];busy:boolean;act:(path:string,body:unknown)=>Promise<void>};
const kinds:Kind[]=["daily","weekly","monthly"];
const labels:Record<Kind,string>={daily:"日报",weekly:"周报",monthly:"月报"};
const date=(value:string)=>new Date(value).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false});
const count=(value:unknown)=>typeof value==="number"&&Number.isFinite(value)?value:"—";

export function Reports({reports,busy,act}:Props){
  const [kind,setKind]=useState<Kind|"all">("all");
  const [expanded,setExpanded]=useState<string|null>(null);
  const shown=kind==="all"?reports:reports.filter(report=>report.kind===kind);
  return <section aria-label="周期报告">
    <div className="report-toolbar">
      <div className="report-tabs" aria-label="报告类型">
        {(["all",...kinds] as const).map(value=><button key={value} className={kind===value?"active":""}
          aria-pressed={kind===value} onClick={()=>{setKind(value);setExpanded(null);}}>
          {value==="all"?"全部":labels[value]}
        </button>)}
      </div>
      <div className="buttons">{(kind==="all"?kinds:[kind]).map(value=>
        <button className="secondary" key={value} disabled={busy} onClick={()=>void act("reports",{kind:value,previous:false})}>生成{labels[value]}</button>)}</div>
    </div>
    <div className="report-caption"><span>最近 50 份 · 上海时间</span><span>自动生成上一周期；手动生成截至当前时间，结束时间不含</span></div>
    {!shown.length?<div className="empty">{reports.length?"暂无此类报告。":"暂无报告。"}</div>:
      <div className="report-table-scroll"><table className="report-table">
        <thead><tr><th scope="col">类型</th><th scope="col">统计周期</th><th scope="col">请求</th><th scope="col">PR</th><th scope="col">Approve</th><th scope="col">操作</th></tr></thead>
        <tbody>{shown.map(report=><Fragment key={report.id}>
          <tr>
            <td>{labels[report.kind as Kind]??report.kind}</td>
            <td className="report-period">{date(report.start_at)} 至 {date(report.end_at)}</td>
            <td>{count(report.facts?.requestMessages)}</td>
            <td>{count(report.facts?.uniquePrs)}</td>
            <td>{count(report.facts?.approvedActions)}</td>
            <td><button className="report-detail-button" aria-expanded={expanded===report.id}
              aria-label={`${expanded===report.id?"收起":"查看"}${labels[report.kind as Kind]??report.kind} ${report.id}`}
              onClick={()=>setExpanded(expanded===report.id?null:report.id)}>{expanded===report.id?"收起":"查看"}</button></td>
          </tr>
          {expanded===report.id&&<tr className="report-content-row"><td colSpan={6}><pre>{report.content}</pre></td></tr>}
        </Fragment>)}</tbody>
      </table></div>}
  </section>;
}
