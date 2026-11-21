# P2 — `packages/llm` (Ollama + Gemini)

**TA:** §7 (all), §8.2 row 1, §22.3 proxy note
**Exit:** `llm.stream()` streams text and tool calls from **Ollama** and **Gemini** plus the `fake` replay provider, all normalised to `StreamEvent`. The router falls back Gemini → Ollama when its circuit opens. Budgets raise `budget_limit`. `structured()` validates zod output and retries once. `embed()` works through Ollama. `boundary.test.ts` passes. Proxy mode works against a test daemon endpoint.

## Default profile config (shipped as `~/.agileforge/llm.yaml` template)

```yaml
profiles:
  dev:       { primary: { provider: ollama, model: qwen2.5-coder:14b },   fallbacks: [ { provider: google, model: gemini-2.5-flash } ] }
  architect: { primary: { provider: google, model: gemini-2.5-pro },      fallbacks: [ { provider: ollama, model: qwen2.5-coder:14b } ] }
  judge:     { primary: { provider: google, model: gemini-2.5-pro } }     # different family from the Ollama debaters
  advisor:   { primary: { provider: google, model: gemini-2.5-pro }, reasoning: high }
  cheap:     { primary: { provider: google, model: gemini-2.5-flash },    fallbacks: [ { provider: ollama, model: qwen2.5-coder:7b } ] }
  utility:   { primary: { provider: google, model: gemini-2.5-flash } }
  embed:                                                                  # every tier is optional; see "Embedding fallback chain"
    primary:   { provider: ollama, model: auto }                          # auto = first installed embed model (nomic-embed-text, mxbai-embed-large, bge-m3, all-minilm, …)
    fallbacks:
      - { provider: google, model: gemini-embedding-001 }                 # only if GEMINI_API_KEY is set
      - { provider: local,  model: Xenova/bge-small-en-v1.5 }             # in-process ONNX via transformers.js, downloaded once with approval
    on_none: degrade                                                      # → no_embeddings: FTS5 + graph retrieval only
budgets: { project_usd: 40, per_sprint_usd: 10, advisor_calls_per_sprint: 6 }
```

## Embedding fallback chain

No embedding model is installed on the dev machine today, so `embed()` has to work with **zero, one or several** embedders available.

```mermaid
flowchart TD
    A["embed() requested"] --> B{"Ollama up and an embed model installed?<br/>(ollama list, family = embedding)"}
    B -- "yes" --> O["Use it"]
    B -- "no" --> C{"GEMINI_API_KEY set and reachable?"}
    C -- "yes" --> G["gemini-embedding-001"]
    C -- "no" --> D{"Local ONNX model cached,<br/>or download approved?"}
    D -- "yes" --> L["transformers.js bge-small (CPU, in-process)"]
    D -- "not yet" --> P["Raise env_install approval:<br/>'download 35 MB embedding model' or 'ollama pull nomic-embed-text'"]
    P -- "skip" --> N
    D -- "no / skipped" --> N["Degraded mode no_embeddings:<br/>embed() returns null, callers use FTS5 + graph"]
```

Rules:
- **Probing happens once at startup** and again on `/env check`. The active tier is shown in `doctor` and the Environment screen, and is emitted as `env.degraded` when it is `no_embeddings`.
- **Vectors are never mixed across models.** Each stored vector records `embed_model` and `dim`. If the active embedder changes (for example you later pull `nomic-embed-text`), the memory package re-embeds in the background, and until that finishes it searches only vectors from the current model, plus FTS.
- **Callers never break.** `embed()` returns `{ vectors: null, reason }` instead of throwing. `memory/retrieve.ts` then drops the vector leg of hybrid search and gives that leg's budget to FTS5 + graph results.
- The `local` provider is the one exception to "Ollama + Gemini only". It isn't a chat provider, it only embeds, and the TA already lists local ONNX (§7.1). It still lives inside `packages/llm/src/embeddings/`, so the one-LLM-folder rule holds.

Model ids are defaults only. P2-04 checks them against the live Gemini `models.list` and `ollama list` output and adjusts the catalog to match.

| ID | Task | Owner |
|---|---|---|
| P2-01 | `vendor(pi)`: copy `packages/ai/src` verbatim + LICENSE + PROVENANCE row | A |
| P2-02 | `llm/types.ts` + `client.ts` + `providers/provider.ts`: exact TA §7.2 interfaces | A |
| P2-03 | Provider registry ("provider is a plugin", adapted from deepseek-harness): one file per provider, registered in `index.ts` | A |
| P2-04 | `models/catalog.ts` (from pi catalog, trimmed to Gemini + Ollama; Ollama price 0) + `catalog.user.ts` (`models.json` overrides) | A |
| P2-05 | `providers/ollama.ts`: thin wrapper over vendored pi-ai if it has an Ollama/OpenAI-compatible adapter, otherwise the `ollama` SDK. Streaming, tool calls, `embed` | A |
| P2-06 | `providers/google.ts`: wrapper over the pi-ai Google adapter (`@google/genai`). Streaming, function calls, thinking → `reasoning_delta`, `embed` | A |
| P2-07 | `providers/fake.ts`: deterministic replay of recorded JSONL streams, plus a recorder | A |
| P2-08 | `stream/normalize.ts` + `accumulate.ts`, with golden tests per provider fixture | A |
| P2-09 | `tools/schema.ts`: zod → Gemini/Ollama tool formats, tool-call argument JSON repair | A |
| P2-10 | `structured/structured.ts`: JSON mode / response schema, validate, one repair retry | A |
| P2-11 | `reliability/retry.ts` (429/5xx/overloaded, honours retry-after, max 3), `limiter.ts` (per-provider concurrency + RPM), `circuit.ts` | A |
| P2-12 | `routing/profiles.ts` + `router.ts` (role routing, patterned on oh-my-pi), YAML loader with per-project override, budget guard → `budget_limit` | A |
| P2-13 | `routing/handoff.ts`: transcript conversion when switching provider mid-session (from pi) | A |
| P2-14 | `usage/tokens.ts` (estimates) + `cost.ts`, emitting `llm.usage` / `cost.*` events through an injected sink (llm stays free of `events`) | A |
| P2-15 | `caching/prompt-cache.ts`: stable-prefix ordering, Gemini context-cache hook (no-op on Ollama) | A |
| P2-16 | `embeddings/probe.ts`: detect the available tiers (Ollama embed models via `/api/tags` + `/api/show`, Gemini key, cached ONNX) → active embedder or `none` | A |
| P2-16b | `embeddings/local.ts`: transformers.js (`@huggingface/transformers`) bge-small on CPU, lazy-loaded; the model download is gated by an approval callback | A |
| P2-16c | `embeddings/embed.ts`: batching, chain fallback on error, `{vectors: null, reason}` when no tier exists, `embed_model` + `dim` returned with every batch; tests for all 4 tiers incl. "nothing installed" | A |
| P2-17 | `auth/keys.ts` (adapted from OpenCode): env → OS keychain → `~/.agileforge/keys.json` (0600); never logged | A |
| P2-18 | Proxy mode: `createLLM({ mode: "proxy", endpoint, token })` sends the same `ChatRequest` to the daemon. Direct mode is used in the daemon | A |
| P2-19 | `test/boundary.test.ts`: greps for provider hostnames/SDK imports outside `packages/llm` + `vendor/pi` | A |
| P2-20 | Live smoke test (skipped in CI without a key/Ollama): `bun run llm:smoke` | B |
