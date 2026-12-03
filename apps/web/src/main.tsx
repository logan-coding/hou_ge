import React,{useCallback,useEffect,useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import "./style.css";
import {assistantNames} from "./assistantNames.js";
import {WorkspaceNavigation,type AssistantGroup,type WorkspaceTab} from "./WorkspaceNavigation.js";
import {prHealth,workerHealth} from "./assistantHealth.js";
import {RequirementsWorkspace,type RequirementsWorkspaceHandle} from "./features/requirements/RequirementsWorkspace.js";
import {type RequirementMode,type RequirementSection} from "./features/requirements/RequirementsNavigation.js";
import {DataManagement} from "./DataManagement.js";
import {FeishuHealth} from "./FeishuHealth.js";
import {Records} from "./Records.js";
import {AuthorStats,type AuthorFilter} from "./AuthorStats.js";
import {Reports,type Report} from "./Reports.js";
import {NotificationReview} from "./NotificationReview.js";
import {RuntimeSummary,SystemAlertModal,type WorkerRuntime} from "./RuntimeStatus.js";

type Settings={
  features:{prApproval:boolean;requirements:boolean};
  requirementsWorker:boolean;
  requirementsRuntime?:{ready:boolean;heartbeat?:string;activeErrors?:Record<string,string>};
  paused:boolean;
  worker:boolean;
  repositoryMode:string;
  repositories:string[];
  chatIds:string[];
  messageMode:string;
  modelEnabled:boolean;
  notificationChatId:string;
  exclusions:{owner:string;repo:string;pr_number:number}[];
  runtime?:WorkerRuntime;
};

const labels:Record<string,string>={
  approved:"已 Approve","already-approved":"已处理",skipped:"已跳过",failed:"失败",
  uncertain:"结果待核对",executing:"执行中","dry-run":"演练",identified:"明确请求",
  ambiguous:"待确认",ignored:"未触发",daily:"日报",weekly:"周报",monthly:"月报",
};
const titles:Record<Exclude<WorkspaceTab,"requirements">,string>={
  actions:"工作记录",statistics:"创建者统计",reports:"周期报告",
  data:"数据清理",settings:"运行设置",
};
const requirementTitles:Record<RequirementMode,string>={
  list:"需求清单",create:"人工新增",input:"录入材料",detail:"需求详情",
};

function App(){
  const [token,setToken]=useState(()=>sessionStorage.getItem("hou-ge-token")??"");
  const [entry,setEntry]=useState("");
  const [tab,setTab]=useState<WorkspaceTab>("actions");
  const [requirementsMode,setRequirementsMode]=useState<RequirementMode>("list");
  const requirementsRef=useRef<RequirementsWorkspaceHandle>(null);
  const menuButtonRef=useRef<HTMLButtonElement>(null);
  const closeButtonRef=useRef<HTMLButtonElement>(null);
  const sidebarRef=useRef<HTMLElement>(null);
  const [menuOpen,setMenuOpen]=useState(false);
  const [expanded,setExpanded]=useState<Record<AssistantGroup,boolean>>({pr:true,requirements:true});
  const [authorFilter,setAuthorFilter]=useState<AuthorFilter>();
  const [reports,setReports]=useState<Report[]>([]);
  const [settings,setSettings]=useState<Settings>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [revision,setRevision]=useState(0);
  const [notice,setNotice]=useState("");

  const api=useCallback(async(path:string,body?:unknown)=>{
    const res=await fetch(`/api/${path}`,{
      method:body===undefined?"GET":"POST",
      headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
      body:body===undefined?undefined:JSON.stringify(body),
    });
    const data=await res.json();
    if(!res.ok)throw new Error(res.status===401?"访问口令无效，请退出后重新输入。":
      res.status===404&&(path.startsWith("pr-activity?")||path.startsWith("pr-author-statistics?")||path==="pr-authors/backfill")?
        "查询接口不可用，请更新并重启 API 服务。":data.error??"请求失败");
    return data;
  },[token]);

  const refresh=useCallback(async()=>{
    if(!token)return;
    try{
      const s:Settings=await api("settings");
      setSettings(s);
      if(!s.features.prApproval && s.features.requirements) setTab(current=>current==="actions"?"requirements":current);
      if(s.features.prApproval && tab!=="requirements") {
        const r=await api("reports");setReports(r);
      } else if(!s.features.prApproval) setReports([]);
      setError("");
    }catch(e){
      setError((e as Error).message);
    }
  },[api,token,tab]);

  useEffect(()=>{
    void refresh();
    const timer=setInterval(()=>void refresh(),10000);
    return()=>clearInterval(timer);
  },[refresh]);

  const pageGroup=tab==="requirements"?assistantNames.requirements:tab==="data"?"系统":assistantNames.pr;
  const pageTitle=tab==="requirements"?requirementTitles[requirementsMode]:titles[tab];
  useEffect(()=>{
    document.title=token?`${pageTitle} - 智能助理工作台`:"智能助理工作台";
  },[token,pageTitle]);

  function closeMenu(restoreFocus=true) {
    setMenuOpen(false);
    if(restoreFocus)requestAnimationFrame(()=>menuButtonRef.current?.focus());
  }

  useEffect(()=>{
    if(!menuOpen)return;
    closeButtonRef.current?.focus();
    const onResize=()=>{
      if(window.innerWidth>800){
        setMenuOpen(false);
        requestAnimationFrame(()=>sidebarRef.current?.querySelector<HTMLButtonElement>('[aria-current="page"]')?.focus());
      }
    };
    const onKeyDown=(event:KeyboardEvent)=>{
      if(event.key==="Escape"){event.preventDefault();closeMenu();return;}
      if(event.key!=="Tab"||!sidebarRef.current)return;
      const buttons=[...sidebarRef.current.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
      if(!buttons.length)return;
      const first=buttons[0],last=buttons[buttons.length-1];
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
    };
    window.addEventListener("keydown",onKeyDown);
    window.addEventListener("resize",onResize);
    return()=>{window.removeEventListener("keydown",onKeyDown);window.removeEventListener("resize",onResize);};
  },[menuOpen]);

  async function act(path:string,body:unknown){
    setBusy(true);
    setNotice("");
    try{
      const result=await api(path,body);
      setError("");
      setNotice(result.status?`核对结果：${labels[result.status]??result.status}`:
        result.queued?"任务已排队，由 worker 按当前模式与规则执行。":"设置已保存。");
      await refresh();
      setRevision(v=>v+1);
    }catch(e){
      setError((e as Error).message);
    }finally{
      setBusy(false);
    }
  }

  function navigateTab(next:Exclude<WorkspaceTab,"requirements">) {
    if(tab!==next&&tab==="requirements"&&requirementsRef.current&&!requirementsRef.current.confirmLeave())return;
    if(next==="actions")setAuthorFilter(undefined);
    setNotice("");
    setTab(next);
    closeMenu();
  }

  function navigateRequirements(section:RequirementSection) {
    if(tab==="requirements"&&requirementsRef.current) {
      if(!requirementsRef.current.navigate(section))return;
    } else {
      setRequirementsMode(section);
      setTab("requirements");
    }
    setNotice("");
    closeMenu();
  }

  function logout() {
    if(tab==="requirements"&&requirementsRef.current&&!requirementsRef.current.confirmLeave())return;
    sessionStorage.removeItem("hou-ge-token");
    setToken("");
    setSettings(undefined);
    closeMenu(false);
  }

  if(!token)return <main className="login">
    <div className="eyebrow">HOU GE / WORKSPACE</div>
    <h1>智能助理工作台</h1>
    <p>管理需求，或查看 {assistantNames.pr} 的工作记录。</p>
    <form onSubmit={e=>{
      e.preventDefault();
      sessionStorage.setItem("hou-ge-token",entry);
      setToken(entry);
      setEntry("");
    }}>
      <label>Web 访问口令<input type="password" value={entry} onChange={e=>setEntry(e.target.value)}
        required autoComplete="current-password" placeholder="填写配置中的 runtime.webToken"/></label>
      <button>进入工作台</button>
    </form>
    <p className="muted">口令仅保留在当前浏览器会话中。</p>
  </main>;

  const feishuError=settings?.runtime?.feishu?.status==="error";
  return <div className="shell">
    <div className="mobile-nav-bar">
      <button ref={menuButtonRef} type="button" className="mobile-menu-button" aria-controls="workspace-sidebar"
        aria-expanded={menuOpen} onClick={()=>setMenuOpen(true)}><span aria-hidden="true">☰</span> 菜单</button>
      <span className="mobile-page-title">{pageGroup} / {pageTitle}</span>
    </div>
    {menuOpen&&<button type="button" className="nav-backdrop" aria-label="关闭导航" onClick={()=>closeMenu()}/>}
    <aside ref={sidebarRef} id="workspace-sidebar" aria-label="工作台导航" className={menuOpen?"is-open":""}>
      <div className="sidebar-top">
        <strong>工作台</strong>
        <button ref={closeButtonRef} type="button" className="mobile-close-button" aria-label="关闭导航"
          onClick={()=>closeMenu()}>×</button>
      </div>
      {settings&&<WorkspaceNavigation features={settings.features} prStatus={prHealth(settings.worker,settings.runtime,settings.paused,error)}
        requirementsStatus={workerHealth(settings.requirementsWorker,settings.requirementsRuntime,error)} tab={tab} requirementMode={requirementsMode} expanded={expanded}
        onToggle={group=>setExpanded(current=>({...current,[group]:!current[group]}))}
        onNavigate={navigateTab} onRequirementNavigate={navigateRequirements}/>}
      <button type="button" className="quiet" onClick={logout}>退出</button>
    </aside>
    <main>
      {tab!=="requirements"&&settings?.features.prApproval&&<SystemAlertModal requestError={error} loaded={settings!==undefined}
        worker={settings?.worker??false} runtime={settings?.runtime}/>}
      <header>
        <div className="page-heading"><div className="page-parent">{pageGroup}</div><h1>{pageTitle}</h1></div>
        {tab!=="requirements"&&settings?.features.prApproval&&<RuntimeSummary worker={settings?.worker??false} paused={settings?.paused??false} runtime={settings?.runtime}/>}
      </header>
      {error&&(!settings||tab==="requirements")&&<div role="alert" className="req-error">{error}</div>}
      {notice&&tab!=="requirements"&&<div role="status" className="notice">{notice}</div>}
      {tab==="requirements"&&settings&&<RequirementsWorkspace ref={requirementsRef} mode={requirementsMode} onModeChange={setRequirementsMode}
        token={token} modelEnabled={settings.modelEnabled} worker={settings.requirementsWorker} runtime={settings.requirementsRuntime}/>}
      {tab==="settings"&&!feishuError&&<FeishuHealth health={settings?.runtime?.feishu}/>}
      {tab==="data"&&<DataManagement api={api} workerRunning={settings?.worker??true} onDeleted={refresh}/>}
      {tab==="actions"&&<Records key={authorFilter?`${authorFilter.author}:${authorFilter.from}:${authorFilter.to}`:"all"}
        api={api} act={act} busy={busy} revision={revision} authorFilter={authorFilter}/>}
      {tab==="statistics"&&<AuthorStats api={api} onSelect={filter=>{
        setAuthorFilter(filter);
        setTab("actions");
      }}/>}
      {tab==="reports"&&<><Reports reports={reports} busy={busy} act={act}/><NotificationReview api={api}/></>}
      {tab==="settings"&&settings&&<>
        <article>
          <div className="row">
            <h3>自动处理</h3>
            <button disabled={busy} onClick={()=>void act("controls",{paused:!settings.paused})}>
              {settings.paused?"恢复助理":"暂停助理"}
            </button>
          </div>
          <p>暂停后停止尚未执行的动作。恢复后可从处理记录重新处理被跳过的请求。</p>
          <dl>
            <dt>仓库范围</dt><dd>{settings.repositoryMode==="any"?"任意可访问仓库":settings.repositories.join("、")}</dd>
            <dt>关注群</dt><dd>{settings.chatIds.join("、")}</dd>
            <dt>消息模式</dt><dd>{settings.messageMode==="events"?"实时事件 + 历史补拉":"准实时轮询"}</dd>
            <dt>请求理解</dt><dd>{settings.modelEnabled?"明确规则 + PI":"明确规则"}</dd>
            <dt>通知目标</dt><dd>{settings.notificationChatId||"未配置，仅在台账查看异常"}</dd>
          </dl>
          <p className="muted">草稿跳过；首次启动之前的历史不处理；新提交需要新的明确群请求。真实 Approve 由 worker 的 APPROVE_ENABLED 开关控制。修改本地配置后，待执行动作会重新核对范围；切换接入模式、数据库或监听凭据请重启服务。</p>
          <button className="secondary" disabled={busy} onClick={()=>void act("settings/reload",{})}>校验并重新读取配置</button>
        </article>
        <article>
          <h3>已排除的 PR</h3>
          {!settings.exclusions.length?<p className="muted">暂无排除项。</p>:
            settings.exclusions.map(e=><div className="row exclusion" key={`${e.owner}/${e.repo}#${e.pr_number}`}>
              <span>{e.owner}/{e.repo} #{e.pr_number}</span>
              <button className="secondary" disabled={busy}
                onClick={()=>void act("exclusions",{owner:e.owner,repo:e.repo,number:e.pr_number,excluded:false})}>
                取消排除
              </button>
            </div>)}
        </article>
      </>}
    </main>
  </div>;
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode><App/></React.StrictMode>
);
