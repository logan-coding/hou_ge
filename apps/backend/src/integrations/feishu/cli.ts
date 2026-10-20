import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Config } from "../../config/load.js";
import { redact } from "../../config/load.js";
import { tenantToken,tokenRefreshDelay } from "./token.js";
import { CliError,retryMessageRead } from "./read-retry.js";
import { hydrateMessages } from "./message-metadata.js";

export function cliEnv(config: Config, identity: "bot" | "user" = config.feishu.identity): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith("LARKSUITE_CLI_")) delete env[name];
  }
  if (identity === "user") return { ...env, TZ: "Asia/Shanghai",
    LARKSUITE_CLI_DEFAULT_AS: "user", LARKSUITE_CLI_STRICT_MODE: "user",
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1", LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1" };
  return { ...env,
    LARKSUITE_CLI_APP_ID: config.feishu.appId,
    LARKSUITE_CLI_APP_SECRET: config.feishu.appSecret,
    LARKSUITE_CLI_BRAND: config.feishu.brand,
    LARKSUITE_CLI_DEFAULT_AS: "bot",
    LARKSUITE_CLI_STRICT_MODE: "bot",
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
    LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1"
  };
}
export async function runCli(config: Config, args: string[]): Promise<unknown> {
  const asIndex = args.indexOf("--as");
  const identity = asIndex >= 0 ? args[asIndex + 1] : config.feishu.identity;
  if (identity !== "bot" && identity !== "user") throw new Error("Explicit CLI identity required");
  const token = identity === "bot" ? await tenantToken(config) : "";
  const redactOutput = (value: string) => token ? redact(config,value).split(token).join("[REDACTED]") : redact(config,value);
  return await new Promise((resolve, reject) => {
    const child = spawn(config.feishu.cliPath, args, {
      env: { ...cliEnv(config,identity), ...(token ? { LARKSUITE_CLI_TENANT_ACCESS_TOKEN: token } : {}) }, stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "", stderr = "";
    let failure: Error | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const terminate = (message: string) => {
      failure = new Error(message);
      child.kill("SIGTERM");
      killTimer ??= setTimeout(() => child.kill("SIGKILL"), 3000);
    };
    const timer = setTimeout(() => terminate("CLI timed out"), 60_000);
    child.stdout.on("data", chunk => {
      stdout += String(chunk);
      if (stdout.length > 8_000_000) terminate("CLI output exceeded limit");
    });
    child.stderr.on("data", chunk => { stderr = (stderr + String(chunk)).slice(-4000); });
    child.on("error", error => { clearTimeout(timer); clearTimeout(killTimer); reject(error); });
    child.on("close", code => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      if (failure) return reject(failure);
      if (code !== 0) {
        let category:string|undefined,subtype:string|undefined;
        // Some CLI versions write their failure envelope to stderr, others to stdout.
        for(const output of [stdout,stderr]){
          try {
            const envelope=JSON.parse(output);
            if(envelope?.ok===false && typeof envelope.error?.type==="string"){
              category=envelope.error.type;
              subtype=envelope.error.subtype;
              break;
            }
          } catch {}
        }
        return reject(new CliError(redactOutput(`CLI exit=${code}: ${stderr || stdout}`),code,category,subtype));
      }
      try {
        let envelope;
        try { envelope = JSON.parse(stdout); }
        catch { throw new Error("CLI returned invalid JSON"); }
        if (!(args[0] === "auth" && args[1] === "status") && envelope.ok !== true) throw new Error("CLI did not return ok=true");
        resolve(envelope);
      } catch (error) { reject(error); }
    });
  });
}
export async function listen(config: Config, consume: (raw: unknown) => Promise<void>,
  signal: AbortSignal): Promise<void> {
  if (config.feishu.identity !== "bot") throw new Error("Event listening requires bot identity");
  if (signal.aborted) return Promise.resolve();
  const token = await tenantToken(config);
  if (signal.aborted) return;
  return new Promise((resolve, reject) => {
    const child = spawn(config.feishu.cliPath,
      ["event", "consume", "im.message.receive_v1", "--as", "bot"], {
        env: { ...cliEnv(config), LARKSUITE_CLI_TENANT_ACCESS_TOKEN: token }, stdio: ["pipe", "pipe", "pipe"]
      });
    let chain = Promise.resolve();
    let pending = 0;
    let failure: unknown;
    let ready = false;
    let renewing = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const terminate = () => {
      child.kill("SIGTERM");
      killTimer ??= setTimeout(() => child.kill("SIGKILL"), 3000);
    };
    const readyTimer = setTimeout(() => {
      if (!ready) { failure = new Error("Feishu not ready in 30 seconds"); terminate(); }
    }, 30_000);
    const abort = () => terminate();
    // Restart long-lived CLI sessions periodically to acquire a fresh TAT.
    const renewalTimer = setTimeout(() => { renewing = true; terminate(); }, tokenRefreshDelay(config));
    signal.addEventListener("abort", abort, { once: true });
    createInterface({ input: child.stderr }).on("line", line => {
      if (line.includes("[event] ready")) { ready = true; clearTimeout(readyTimer); }
      console.error(redact(config, line).split(token).join("[REDACTED]"));
    });
    createInterface({ input: child.stdout }).on("line", line => {
      if (!line.trim()) return;
      pending++;
      if (pending > 1000) {
        failure = new Error("Feishu input backlog exceeded; reconnect and backfill");
        terminate();
        return;
      }
      chain = chain.then(async () => {
        if (failure) return;
        let raw: unknown;
        try { raw = JSON.parse(line); }
        catch { throw new Error("Invalid Feishu NDJSON event"); }
        await consume(raw);
      })
        .catch(error => { failure = error; terminate(); })
        .finally(() => { pending--; });
    });
    child.on("error", error => { failure = error; });
    child.on("close", code => {
      clearTimeout(readyTimer);
      clearTimeout(renewalTimer);
      clearTimeout(killTimer);
      signal.removeEventListener("abort", abort);
      void chain.then(() => {
        if (failure) reject(failure);
        else if (signal.aborted || renewing) resolve();
        else reject(new Error(`Feishu listener exited code=${code}`));
      });
    });
    // Keep stdin open. Unbounded event consume exits on stdin EOF.
  });
}
export async function verifyUser(config: Config) {
  const status = await runCli(config,["auth","status","--json"]) as {
    appId?: string; identities?: { user?: { available?: boolean; scope?: string } } };
  if (status.appId !== config.feishu.appId) throw new Error("CLI local app differs from feishu.appId; configure and authorize the same app");
  const user = status.identities?.user;
  if (!user?.available || !user.scope?.split(/\s+/).includes("search:message")) {
    throw new Error('User search authorization unavailable; run lark-cli auth login --scope "search:message"');
  }
}
export async function pullChat(config: Config, chatId: string, start: Date, end: Date) {
  const identity=config.feishu.identity;
  const originals=(messages:unknown[])=>hydrateMessages(messages,chatId,ids=>
    retryMessageRead(()=>runCli(config,["api","GET","/open-apis/im/v1/messages/mget",
      "--as",identity,"--params",JSON.stringify({message_ids:ids}),"--format","json"])),identity);
  if (config.feishu.messageSource.mode === "search") {
    await verifyUser(config);
    const messages: unknown[] = [];
    const seen = new Set<string>();
    let token = "";
    for (let page = 0; page < 1000; page++) {
      // Search rejects fractional seconds despite ISO 8601 validity.
      const envelope = await retryMessageRead(()=>runCli(config,["im","+messages-search","--as","user",
        "--chat-id",chatId,"--start",start.toISOString().replace(/\.\d{3}Z$/,"Z"),
        "--end",end.toISOString().replace(/\.\d{3}Z$/,"Z"),
        "--page-size","30","--no-reactions","--format","json",
        ...(token ? ["--page-token",token] : [])])) as {
          identity?: string; data?: { messages?: unknown[]; has_more?: boolean; page_token?: string; notice?: string };
          meta?: { pagination?: { complete?: boolean } } };
      const data = envelope.data;
      if (envelope.identity !== "user" || !Array.isArray(data?.messages) ||
          typeof data.has_more !== "boolean" || data.notice || envelope.meta?.pagination?.complete === false) {
        throw new Error("Incomplete or malformed user search; cursor not advanced");
      }
      messages.push(...data.messages);
      if (!data.has_more) return originals(messages);
      if (!data.page_token || seen.has(data.page_token)) throw new Error("Invalid search pagination; cursor not advanced");
      token = data.page_token;
      seen.add(token);
    }
    throw new Error("Search page limit exceeded; cursor not advanced");
  }
  const envelope = await retryMessageRead(()=>runCli(config, ["im", "+chat-messages-list", "--as", "bot",
    "--chat-id", chatId, "--start", start.toISOString(), "--end", end.toISOString(),
    "--order", "asc", "--page-size", "50", "--page-all", "--page-limit", "1000",
    "--no-reactions", "--format", "json"])) as {
      data: { messages?: unknown[]; has_more?: boolean };
      meta?: { pagination?: { complete?: boolean } };
    };
  if (envelope.data.has_more || envelope.meta?.pagination?.complete === false) {
    throw new Error("Incomplete history pagination; cursor not advanced");
  }
  if (!Array.isArray(envelope.data.messages)) throw new Error("Missing history messages array; cursor not advanced");
  return originals(envelope.data.messages);
}
