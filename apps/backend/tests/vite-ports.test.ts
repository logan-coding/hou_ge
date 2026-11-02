import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import viteConfig from "../../web/vite.config.js";

test("Vite uses a strict frontend port and reads the configured API port",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"hou-ge-vite-"));
  const path=join(dir,"config.json");
  const previous=process.env.HOU_GE_CONFIG;
  try {
    process.env.HOU_GE_CONFIG=path;
    await writeFile(path,JSON.stringify({runtime:{port:18401}}));
    const config=await viteConfig({command:"serve",mode:"development",isSsrBuild:false,isPreview:false});
    assert.equal(config.server?.port,18173);
    assert.equal(config.server?.strictPort,true);
    assert.equal(config.server?.proxy?.["/api"],"http://127.0.0.1:18401");
    await writeFile(path,"invalid");
    assert.throws(()=>viteConfig({command:"serve",mode:"development",isSsrBuild:false,isPreview:false}),/Invalid API runtime.port/);
    const build=await viteConfig({command:"build",mode:"production",isSsrBuild:false,isPreview:false});
    assert.equal(build.server?.proxy?.["/api"],"http://127.0.0.1:18317");
  } finally {
    if(previous===undefined)delete process.env.HOU_GE_CONFIG;else process.env.HOU_GE_CONFIG=previous;
    await rm(dir,{recursive:true,force:true});
  }
});
