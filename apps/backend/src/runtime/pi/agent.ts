import { randomUUID } from "node:crypto";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { createModels, createProvider, type Model, type Api } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { AppConfig } from "../../config/load.js";

export async function runAgent(config: AppConfig, prompt: string, input: string,
  tools: AgentTool[], maxTurns = 4): Promise<string> {
  return (await runAgentDetailed(config,prompt,input,tools,maxTurns)).text;
}
export async function runAgentDetailed(config: AppConfig, prompt: string, input: string,
  tools: AgentTool[], maxTurns = 4, maxOutputTokens?:number) {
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
    streamFn:(model,context,options)=>models.streamSimple(model,context,
      maxOutputTokens?{...options,maxTokens:maxOutputTokens}:options),
    getApiKey:async () => settings.apiKey,
    toolExecution:"sequential",
    finishTurn:() => ++turns >= maxTurns ? {action:"end"} : undefined
  });
  const timer = setTimeout(() => agent.abort(),settings.timeoutSeconds*1000);
  try {
    await agent.prompt(input);
    if (agent.state.errorMessage) throw new Error("PI model request failed");
    const last = [...agent.state.messages].reverse().find(m => m.role === "assistant");
    if (!last || last.role !== "assistant") throw new Error("PI returned an empty response");
    if (last.stopReason === "error" || last.stopReason === "aborted") {
      throw new Error(`PI stopped with ${last.stopReason}`);
    }
    const text=last.content.filter(c => c.type === "text").map(c => c.text).join("\n");
    // Provider adapters may expose default zero counts when usage is unavailable. Never invent a cost.
    const usage=last.usage && last.usage.totalTokens>0 ? {input:last.usage.input,output:last.usage.output,totalTokens:last.usage.totalTokens} : null;
    return {text,stopReason:last.stopReason,usage};
  } finally { clearTimeout(timer); agent.abort(); }
}
