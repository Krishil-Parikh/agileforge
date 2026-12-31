# AGENTS.md — rules for anyone (human or agent) changing this repo

1. **Read `docs/technical_approach.md` and `docs/design.md` first.** The build plan is in `docs/plan/`.
2. **One LLM folder.** Only `packages/llm` (and `vendor/pi`) may import a model SDK or call a model endpoint. Everything else calls `@agileforge/llm`. Enforced by `bun run boundaries` and `packages/llm/test/boundary.test.ts`.
3. **Front doors only.** Import other packages via `@agileforge/<name>` (their `src/index.ts`). Never deep paths.
4. **Dependency directions** are fixed (TA §6.3) and encoded in `.dependency-cruiser.cjs`.
5. **Files < ~300 lines, one concern per file**, explicit names, no magic DI.
6. **Copied code is labelled.** Verbatim copies live in `vendor/<source>/` with their LICENSE, and are recorded in `vendor/PROVENANCE.md`. Adapted files carry a header `// Adapted from <repo>@<sha>:<path> — <what changed>`.
7. **LLM providers:** Ollama + Gemini + 100milionseek (`hms`, OpenAI-compatible DeepSeek, key `HMS_API_KEY`) + OpenRouter (`openrouter`, keys `OPENROUTER_API_KEY=key_1,key_2` in `.env`) (+ `fake` for tests, `local` ONNX for embeddings only).
8. **Commits:** small, pushed, through `scripts/commit-as.sh <A|B>` (see `docs/plan/commit-protocol.md`).
9. `bun run check` must pass before every push.
