// Test helper: a DirectLLM whose every profile routes to one scripted FakeProvider.
import {
  createKeyStore,
  createLLM,
  FakeProvider,
  loadLLMConfig,
  ModelCatalog,
  PROFILES,
  ProviderRegistry,
} from "@agileforge/llm";

type FakeOptions = NonNullable<ConstructorParameters<typeof FakeProvider>[0]>;

export function fakeLLM(turns: FakeOptions["turns"], opts: Omit<FakeOptions, "turns"> = {}) {
  const provider = new FakeProvider({ turns, ...opts });
  const base = loadLLMConfig({ home: "/nonexistent" });
  const profiles = Object.fromEntries(
    PROFILES.map((p) => [p, { primary: { provider: "fake", model: "fake-model" }, fallbacks: [] }]),
  );
  const llm = createLLM({
    registry: new ProviderRegistry().register(provider),
    keys: createKeyStore({ env: {}, path: "/nonexistent" }),
    catalog: new ModelCatalog(),
    config: { ...base, profiles },
    sleep: async () => undefined,
  });
  return { llm, provider };
}
