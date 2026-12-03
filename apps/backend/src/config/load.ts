import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const repository = z.string().transform((value,ctx) => {
  const raw=value.trim();
  const url=raw.match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/?$/);
  const name=url ? url[1] : raw;
  if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name)){
    ctx.addIssue({code:"custom",message:"Expected owner/repo or GitHub repository URL"});
    return z.NEVER;
  }
  return name.toLowerCase();
});
export const schema = z.object({
  schemaVersion: z.literal(1),
  feishu: z.object({
    cliPath: z.string().min(1),
    brand: z.literal("feishu"),
    identity: z.enum(["bot", "user"]),
    appId: z.string().min(1),
    appSecret: z.string().min(1),
    chatIds: z.array(z.string().regex(/^oc_[A-Za-z0-9]+$/)).min(1),
    messageSource: z.object({
      mode: z.enum(["events", "polling", "search"]),
      pollIntervalSeconds: z.number().int().positive(),
      overlapSeconds: z.number().int().nonnegative()
    }),
    notifications: z.object({ chatId: z.string() })
  }).refine(value => (value.identity === "user") === (value.messageSource.mode === "search"),
    { message: "user identity requires search mode; bot requires events or polling", path: ["messageSource", "mode"] }),
  github: z.object({
    apiBaseUrl: z.literal("https://api.github.com"),
    auth: z.object({ mode: z.literal("token"), token: z.string().min(1) }),
    repositories: z.array(repository).nullable().optional()
      .transform(value => [...new Set((value ?? []).map(v => v.toLowerCase()))]),
    syncIntervalSeconds: z.number().int().positive()
  }),
  runtime: z.object({
    databaseUrl: z.string().min(1),
    host: z.string(),
    port: z.number().int().positive(),
    webToken: z.string().min(24),
    myName: z.string().min(1)
  }),
  model: z.object({
    enabled: z.boolean(),
    provider: z.enum(["anthropic", "openai"]),
    baseUrl: z.string().trim().refine(value => {
      if (!value) return true;
      try {
        const url = new URL(value);
        return ["https:", "http:"].includes(url.protocol) &&
          !url.username && !url.password && !url.search && !url.hash;
      } catch { return false; }
    }, "Expected HTTP(S) API base URL without credentials, query or fragment").optional(),
    modelId: z.string().min(1),
    apiKey: z.string(),
    timeoutSeconds: z.number().int().positive()
  }).optional()
});
// Keep the legacy v1 schema and its PR-only semantics for existing installations.
const schemaV2Object = z.object({
  schemaVersion: z.literal(2),
  features: z.object({prApproval:z.boolean(),requirements:z.boolean()}).strict(),
  runtime: schema.shape.runtime,
  model: schema.shape.model,
  feishu: schema.shape.feishu.optional(),
  github: schema.shape.github.optional()
}).superRefine((value,ctx) => {
  if (value.features.prApproval && !value.feishu) ctx.addIssue({code:"custom",path:["feishu"],message:"Required when PR approval is enabled"});
  if (value.features.prApproval && !value.github) ctx.addIssue({code:"custom",path:["github"],message:"Required when PR approval is enabled"});
  if (value.model?.enabled && !value.model.apiKey.trim()) ctx.addIssue({code:"custom",path:["model","apiKey"],message:"Required when model is enabled"});
});
export const schemaV2 = z.preprocess(value=>{
  if(typeof value!=="object" || value===null) return value;
  const raw=value as Record<string,unknown>;
  const features=raw.features as {prApproval?:unknown}|undefined;
  // Disabled PR credentials may remain incomplete in a shared config; never use or expose them.
  if(features?.prApproval===false) {const {feishu,github,...rest}=raw;return rest;}
  return value;
},schemaV2Object);
export type Config = z.infer<typeof schema>;
export type AppConfig = Config | z.infer<typeof schemaV2>;
export function featuresFor(config: AppConfig) {
  return config.schemaVersion === 1 ? {prApproval:true,requirements:false} : config.features;
}
export function requirePrConfig(config: AppConfig): Config {
  if (!featuresFor(config).prApproval || !config.feishu || !config.github) {
    throw Object.assign(new Error("PR approval is not enabled"), {statusCode:404});
  }
  // The PR integration only needs the v1 fields; do not invent credentials for disabled features.
  return {...config,schemaVersion:1,feishu:config.feishu,github:config.github};
}
export function loadConfig(): AppConfig {
  const path = resolve(root, process.env.HOU_GE_CONFIG ?? "config/integrations.local.json");
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, "utf8")); }
  catch { throw new Error("Configuration file is missing, unreadable or invalid JSON"); }
  const result = (typeof raw === "object" && raw !== null && "schemaVersion" in raw && raw.schemaVersion === 2 ? schemaV2 : schema).safeParse(raw);
  if (!result.success) {
    const fields = result.error.issues.map(issue => issue.path.join(".")).join(", ");
    throw new Error(`Invalid configuration fields: ${fields}`);
  }
  if (result.data.model?.enabled && !result.data.model.apiKey.trim()) {
    throw new Error("model.apiKey is required when enabled");
  }
  // Explicit process-local opt-in lets a new API/requirements worker share
  // a legacy v1 config without changing what an already-running PR worker reads.
  const override = process.env.HOU_GE_ENABLE_REQUIREMENTS;
  if (override !== undefined && override !== "0" && override !== "1") {
    throw new Error("HOU_GE_ENABLE_REQUIREMENTS must be 0 or 1");
  }
  if (override === "1") {
    if (result.data.schemaVersion === 1) {
      return {...result.data,schemaVersion:2 as const,features:{prApproval:true,requirements:true}};
    }
    if (!result.data.features.requirements) {
      throw new Error("Requirements disabled in v2 configuration");
    }
  }
  return result.data;
}
export class ConfigStore {
  private config: AppConfig;
  constructor(private readonly read = loadConfig) { this.config = read(); }
  // Fail closed if a newly edited configuration is invalid.
  current(): AppConfig { this.config = this.read(); return this.config; }
}
export function redact(config: AppConfig, value: unknown): string {
  let text = value instanceof Error ? value.message : String(value);
  for (const secret of [config.feishu?.appSecret ?? "", config.github?.auth.token ?? "",
    config.runtime.webToken, config.model?.apiKey ?? "", config.runtime.databaseUrl]) {
    if (secret) text = text.split(secret).join("[REDACTED]");
  }
  return text;
}
