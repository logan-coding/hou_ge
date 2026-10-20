import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { z } from "zod";

export const serviceSettingsSchema = z.object({
  version:z.literal(1),
  root:z.string().min(1),
  nodePath:z.string().min(1),
  configPath:z.string().min(1),
  cliDirectory:z.string().min(1),
  approveEnabled:z.enum(["0","1"]),
  sendFeishu:z.enum(["0","1"])
}).strict();
export type ServiceSettings = z.infer<typeof serviceSettingsSchema>;

export function servicePaths(root: string, home: string, uid: number) {
  const label = `com.hou-ge.worker.${createHash("sha256").update(root).digest("hex").slice(0,12)}`;
  const directory = join(root,".run","worker");
  return {
    label, domain:`gui/${uid}`, target:`gui/${uid}/${label}`, directory,
    plist:join(home,"Library","LaunchAgents",`${label}.plist`),
    settings:join(root,"config","worker.local.json"),
    stdout:join(directory,"stdout.log"), stderr:join(directory,"stderr.log")
  };
}

export function selectMode(name: string, supplied: string | undefined, saved?: "0" | "1"): "0" | "1" {
  const value = supplied ?? saved;
  if (value !== "0" && value !== "1") throw new Error(`Set ${name}=0 or ${name}=1 explicitly when installing the worker.`);
  return value;
}

function xml(value: string) {
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value)) throw new Error("LaunchAgent values contain invalid control characters");
  return value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
    .replaceAll('"',"&quot;").replaceAll("'","&apos;");
}
export function launchEnvironment(settings: ServiceSettings, home: string) {
  return {
    HOME:home,
    PATH:[...new Set([dirname(settings.nodePath),settings.cliDirectory,"/opt/homebrew/bin","/usr/local/bin","/usr/bin","/bin","/usr/sbin","/sbin"])].join(":"),
    HOU_GE_CONFIG:settings.configPath,
    APPROVE_ENABLED:settings.approveEnabled,
    SEND_FEISHU:settings.sendFeishu,
    LANG:"en_US.UTF-8"
  };
}
export function renderLaunchAgent(settings: ServiceSettings, home: string, uid: number) {
  const p=servicePaths(settings.root,home,uid);
  const string=(value:string)=>`<string>${xml(value)}</string>`;
  const entry=(key:string,value:string)=>`<key>${xml(key)}</key>${string(value)}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${entry("Label",p.label)}
<key>ProgramArguments</key><array>${[settings.nodePath,"--import","tsx","apps/backend/src/entrypoints/worker.ts"].map(string).join("")}</array>
${entry("WorkingDirectory",settings.root)}
<key>EnvironmentVariables</key><dict>${Object.entries(launchEnvironment(settings,home)).map(([key,value])=>entry(key,value)).join("")}</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>30</integer>
<key>ExitTimeOut</key><integer>180</integer>
<key>Umask</key><integer>63</integer>
${entry("StandardOutPath",p.stdout)}
${entry("StandardErrorPath",p.stderr)}
</dict></plist>
`;
}
