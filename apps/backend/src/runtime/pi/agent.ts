import { randomUUID } from "node:crypto";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { createModels, createProvider, type Model, type Api } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { Config } from "../../config/load.js";

export async function runAgent(config: Config, prompt: string, input: string,
  tools: AgentTool[], maxTurns = 4): Promise<string> {
  const settings = config.model;
  if (!settings?.enabled) throw new Error("Model is not enabled");
  const models = createModels();
  let model: Model<Api>;
  if (settings.provider === "openai") {
    // Explicit Chat Completions transport also supports compatible gateways and custom model IDs.
    model = {
      id: settings.modelId, name: settings.modelId, provider: "openai",
      api: "openai-completions", baseUrl: (settings.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, ""),
      input: ["text"], reasoning: false, contextWindow: 32768, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsStore: false, supportsDeveloperRole: false, maxTokensField: "max_tokens" }
    };
    models.setProvider(createProvider({
      id: "openai", models: [model], auth: { apiKey: { name: "API key", resolve: async () => ({ auth: { apiKey: settings.apiKey } }) } },
      api: openAICompletionsApi()
    }));
  } else {
    models.setProvider(anthropicProvider());
    const catalogModel = models.getModel("anthropic",settings.modelId);
    if (!catalogModel) throw new Error("Configured modelId not found in PI model catalog");
    model = settings.baseUrl ?
      { ...catalogModel, baseUrl: settings.baseUrl.replace(/\/+$/, "") } : catalogModel;
  }
  let turns = 0;
  const agent = new Agent({
    initialState: {systemPrompt:prompt,model,tools},
    sessionId:randomUUID(),
    streamFn:models.streamSimple.bind(models),
    getApiKey:async () => settings.apiKey,
    toolExecution:"sequential",
    finishTurn:() => ++turns >= maxTurns ? {action:"end"} : undefined
  });
  const timer = setTimeout(() => agent.abort(),settings.timeoutSeconds*1000);
  try {
    await agent.prompt(input);
    if (agent.state.errorMessage) throw new Error("PI model request failed");
    const last = [...agent.state.messages].reverse().find(m => m.role === "assistant");
    if (!last || last.role !== "assistant") return "";
    if (last.stopReason === "error" || last.stopReason === "aborted") {
      throw new Error(`PI stopped with ${last.stopReason}`);
    }
    return last.content.filter(c => c.type === "text").map(c => c.text).join("\n");
  } finally { clearTimeout(timer); agent.abort(); }
}
