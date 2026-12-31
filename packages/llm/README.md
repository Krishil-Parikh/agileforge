# @agileforge/llm

EVERYTHING LLM: providers (Ollama, Gemini, 100milionseek `hms`, OpenRouter with key rotation, fake), model catalog, routing, streaming, structured output, cost, embeddings. The only package allowed to talk to a model provider.

## Public API

Everything is exported from `src/index.ts`. Other packages must import only from there.

## Depends on

- `@agileforge/shared`
