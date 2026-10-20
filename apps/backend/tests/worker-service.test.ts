import {test} from "node:test";
import assert from "node:assert/strict";
import {launchEnvironment,renderLaunchAgent,selectMode,servicePaths,type ServiceSettings} from "../src/runtime/worker-service-config.js";
import {WorkerServiceControl,type ServiceAdapter,type ServiceProcess,type WorkerSnapshot} from "../src/runtime/worker-service-control.js";

const settings:ServiceSettings={version:1,root:"/tmp/hou & ge",nodePath:"/tmp/node24/bin/node",
  configPath:"/tmp/hou & ge/config/integrations.local.json",cliDirectory:"/tmp/cli/bin",approveEnabled:"1",sendFeishu:"0"};
test("LaunchAgent quotes paths and runs Node directly with explicit modes and a stable environment",()=>{
  const plist=renderLaunchAgent(settings,"/tmp/home",501);
  assert.ok(plist.includes("/tmp/hou &amp; ge"));
  assert.ok(plist.includes("<string>apps/backend/src/entrypoints/worker.ts</string>"));
  assert.ok(!plist.includes("/bin/sh"));
  assert.deepEqual(launchEnvironment(settings,"/tmp/home"),{
    HOME:"/tmp/home",PATH:"/tmp/node24/bin:/tmp/cli/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    HOU_GE_CONFIG:settings.configPath,APPROVE_ENABLED:"1",SEND_FEISHU:"0",LANG:"en_US.UTF-8"
  });
  assert.notEqual(servicePaths("/tmp/a","/tmp/home",501).label,servicePaths("/tmp/b","/tmp/home",501).label);
});
test("installation requires explicit modes initially and preserves saved modes on reinstall",()=>{
  assert.throws(()=>selectMode("APPROVE_ENABLED",undefined),/explicitly/);
  assert.throws(()=>selectMode("SEND_FEISHU","yes","0"),/explicitly/);
  assert.equal(selectMode("APPROVE_ENABLED",undefined,"1"),"1");
  assert.equal(selectMode("APPROVE_ENABLED","0","1"),"0");
  assert.throws(()=>renderLaunchAgent({...settings,root:"/tmp/\u0000"},"/tmp/home",501),/control characters/);
});

function fixture() {
  let clock=1_000_000, process:ServiceProcess|null=null, alive=false, stopping=false;
  let snapshot:WorkerSnapshot={lease:null,runtime:null};
  const calls:string[]=[];
  const ready=()=>{
    process={pid:42,state:"running"};alive=true;
    snapshot={lease:{dbPid:99,applicationName:"hou-ge-worker:42"},
      runtime:{pid:42,ready:true,heartbeat:new Date(clock).toISOString()}};
  };
  const adapter:ServiceAdapter={
    loaded:async()=>process,database:async()=>snapshot,
    load:async()=>{calls.push("load");assert.equal(alive,false,"Old process must exit before replacement");ready();},
    unload:async()=>{calls.push("unload");process=null;stopping=true;},
    alive:()=>alive,now:()=>clock,
    sleep:async()=>{calls.push("wait");clock+=1000;if(stopping){alive=false;snapshot={lease:null,runtime:null};}}
  };
  return {adapter,calls,ready,setSnapshot:(value:WorkerSnapshot)=>{snapshot=value;}};
}
test("start of a healthy loaded service is idempotent",async()=>{
  const f=fixture();f.ready();
  assert.equal((await new WorkerServiceControl(f.adapter).start()).pid,42);
  assert.deepEqual(f.calls,[]);
});
test("a first start loads the service and waits for its own ready heartbeat",async()=>{
  const f=fixture();
  assert.equal((await new WorkerServiceControl(f.adapter).start()).pid,42);
  assert.deepEqual(f.calls,["load"]);
});
test("start refuses an unmanaged lock holder without loading another worker",async()=>{
  const f=fixture();f.setSnapshot({lease:{dbPid:10,applicationName:""},runtime:null});
  await assert.rejects(new WorkerServiceControl(f.adapter).start(),/already held/);
  assert.deepEqual(f.calls,[]);
});
test("restart waits for the old process to exit before loading its replacement",async()=>{
  const f=fixture();f.ready();
  await new WorkerServiceControl(f.adapter).restart();
  assert.deepEqual(f.calls,["unload","wait","load"]);
});
test("shutdown timeout never starts a replacement",async()=>{
  const f=fixture();f.ready();f.adapter.alive=()=>true;
  await assert.rejects(new WorkerServiceControl(f.adapter,2000,2000).restart(),/no replacement/);
  assert.ok(!f.calls.includes("load"));
});
test("restart also waits for the old database lease after the process exits",async()=>{
  const f=fixture();f.ready();f.adapter.alive=()=>false;
  await new WorkerServiceControl(f.adapter).restart();
  assert.deepEqual(f.calls,["unload","wait","load"]);
});
test("a fresh heartbeat from a different process cannot satisfy readiness",async()=>{
  const f=fixture();f.ready();
  f.setSnapshot({lease:{dbPid:99,applicationName:"hou-ge-worker:42"},
    runtime:{pid:41,ready:true,heartbeat:new Date(1_000_000).toISOString()}});
  await assert.rejects(new WorkerServiceControl(f.adapter,2000).start(),/did not become ready/);
});
test("a stale ready heartbeat cannot satisfy startup",async()=>{
  const f=fixture();f.ready();
  f.setSnapshot({lease:{dbPid:99,applicationName:"hou-ge-worker:42"},
    runtime:{pid:42,ready:true,heartbeat:new Date(0).toISOString()}});
  await assert.rejects(new WorkerServiceControl(f.adapter,2000).start(),/did not become ready/);
});
