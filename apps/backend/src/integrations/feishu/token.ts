import { createHash } from "node:crypto";
import type { Config } from "../../config/load.js";
const cache = new Map<string,{value:string;until:number}>();
const pending = new Map<string,Promise<string>>();
function cacheKey(config: Config) {
  return createHash("sha256").update(JSON.stringify([config.feishu.appId,config.feishu.appSecret])).digest("hex");
}
export function tokenRefreshDelay(config: Config) {
  return Math.max(1000,Math.min(30*60_000,(cache.get(cacheKey(config))?.until ?? Date.now())-Date.now()));
}
export async function tenantToken(config: Config): Promise<string> {
  const key = cacheKey(config);
  const saved = cache.get(key);
  if (saved && saved.until > Date.now()) return saved.value;
  const running = pending.get(key);
  if (running) return running;
  const request = (async () => {
    const response = await fetch("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({app_id:config.feishu.appId,app_secret:config.feishu.appSecret}),
      signal:AbortSignal.timeout(20_000)
    });
    if (!response.ok) throw new Error(`Feishu token HTTP ${response.status}`);
    let data: {code?:number;tenant_access_token?:string;expire?:number};
    try { data = await response.json(); } catch { throw new Error("Invalid Feishu token response"); }
    if (!data || data.code !== 0 || typeof data.tenant_access_token !== "string" || !data.tenant_access_token ||
        typeof data.expire !== "number" || !Number.isFinite(data.expire) || data.expire <= 0) {
      throw new Error(`Feishu bot token unavailable (code=${typeof data?.code === "number" ? data.code : "invalid"}); verify application credentials`);
    }
    // Avoid retaining old credentials indefinitely when configuration changes.
    cache.clear();
    cache.set(key,{value:data.tenant_access_token,until:Date.now()+Math.max(0,data.expire-120)*1000});
    return data.tenant_access_token;
  })();
  pending.set(key,request);
  try { return await request; } finally { pending.delete(key); }
}
