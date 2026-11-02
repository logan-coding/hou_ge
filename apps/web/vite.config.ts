import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import {existsSync,readFileSync} from "node:fs";
import {dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"../..");
function configuredApiPort() {
  const configPath=resolve(root,process.env.HOU_GE_CONFIG??"config/integrations.local.json");
  if(existsSync(configPath)){
    try {
      const config=JSON.parse(readFileSync(configPath,"utf8"));
      if(!Number.isInteger(config.runtime?.port)||config.runtime.port<1||config.runtime.port>65535) throw new Error();
      return config.runtime.port as number;
    } catch {
      throw new Error("Invalid API runtime.port in integration configuration");
    }
  }
  return 18317;
}
export default defineConfig(({command})=>({plugins:[react()],server:{port:18173,strictPort:true,
  proxy:{"/api":`http://127.0.0.1:${command==="serve"?configuredApiPort():18317}`}}}));
