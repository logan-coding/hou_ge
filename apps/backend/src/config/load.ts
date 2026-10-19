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
export type Config = z.infer<typeof schema>;
export function loadConfig(): Config {
  const path = resolve(root, process.env.HOU_GE_CONFIG ?? "config/integrations.local.json");
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, "utf8")); }
  catch { throw new Error("Configuration file is missing, unreadable or invalid JSON"); }
  const result = schema.safeParse(raw);
  if (!result.success) {
    const fields = result.error.issues.map(issue => issue.path.join(".")).join(", ");
    throw new Error(`Invalid configuration fields: ${fields}`);
  }
  if (result.data.model?.enabled && !result.data.model.apiKey) {
    throw new Error("model.apiKey is required when enabled");
  }
  return result.data;
}
export class ConfigStore {
  private config: Config;
  constructor(private readonly read = loadConfig) { this.config = read(); }
  // Fail closed if a newly edited configuration is invalid.
  current(): Config { this.config = this.read(); return this.config; }
}
export function redact(config: Config, value: unknown): string {
  let text = value instanceof Error ? value.message : String(value);
  for (const secret of [config.feishu.appSecret, config.github.auth.token,
    config.runtime.webToken, config.model?.apiKey ?? "", config.runtime.databaseUrl]) {
    if (secret) text = text.split(secret).join("[REDACTED]");
  }
  return text;
}
