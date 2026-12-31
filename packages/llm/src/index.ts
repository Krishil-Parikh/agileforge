// @agileforge/llm — the only package that talks to model providers (TA §7, rule P2).

export { createKeyStore, type KeyStore, keysPath, NO_KEYS_ENV, saveKey } from "./auth/keys.ts";
export { composeSystem, type PromptParts, prefixKey } from "./caching/prompt-cache.ts";
export {
  type CreateLLMOptions,
  createLLM,
  DirectLLM,
  type DirectOptions,
  defaultRegistry,
  handleProxyRequest,
  type LLMCallTrace,
  type LLMClient,
  ProxyLLM,
  type ProxyOptions,
  textOf,
} from "./client.ts";
export { type ActiveEmbedder, Embeddings } from "./embeddings/embed.ts";
export { BUILTIN_MODELS, ModelCatalog, type ModelInfo } from "./models/catalog.ts";
export { agileforgeHome, loadCatalog } from "./models/catalog.user.ts";
export {
  checkOpenRouterKeys,
  type OpenRouterKeyCheck,
  openRouterKeys,
  putModelFirst,
} from "./openrouter-setup.ts";
export {
  FakeProvider,
  type FakeTurn,
  fake,
  hashVector,
  loadRecording,
  recordingProvider,
} from "./providers/fake.ts";
export { GoogleProvider } from "./providers/google.ts";
export { HMS_BASE, HMS_COMPAT, HmsProvider } from "./providers/hms.ts";
export { OllamaProvider } from "./providers/ollama.ts";
export { OPENROUTER_DEFAULT_MODEL, OpenRouterProvider } from "./providers/openrouter.ts";
export { type Provider, ProviderRegistry, type ProviderStreamRequest } from "./providers/provider.ts";
export { classifyError } from "./reliability/classify.ts";
export { handoff } from "./routing/handoff.ts";
export { AUTO, DEFAULT_LLM_YAML, type LLMConfig, loadLLMConfig } from "./routing/profiles.ts";
export { type BudgetDecision, type BudgetGuard, Router } from "./routing/router.ts";
export { type Accumulated, Accumulator, accumulate } from "./stream/accumulate.ts";
export { repairJson, toWireTool, toWireTools } from "./tools/schema.ts";
export * from "./types.ts";
export { addUsage, costOf, ZERO_USAGE } from "./usage/cost.ts";
export { estimateTextTokens, estimateTokens } from "./usage/tokens.ts";
export const PACKAGE_NAME = "@agileforge/llm";
export {
  chooseGeminiChain,
  contextVariantName,
  detectOllama,
  ensureContextVariant,
  type GeminiModel,
  listGeminiModels,
  llmYaml,
  OLLAMA_AGENT_CONTEXT,
  ollamaToolSupport,
  writeModelEntries,
} from "./setup.ts";
