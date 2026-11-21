# P14 — Stretch: items the TA defers past v1

These items are **not** required for v1. The TA marks them "Skip (v1)", "v2" or "later", and they are listed here so nothing in the TA goes unaccounted for. Each one is a self-contained branch and PR.

| ID | Item | TA ref | Source to copy |
|---|---|---|---|
| P14-01 | Extra providers: `anthropic.ts`, `openai.ts`, `openai-compatible.ts`, `openrouter.ts` (one file each, wrapping vendored pi-ai) | §7.1 | pi `packages/ai` |
| P14-03 | AST-aware edits | §8.3 | oh-my-pi |
| P14-04 | DAP debugger tools for debugging mode | §8.3 | oh-my-pi |
| P14-05 | Codemode (agent composes tool calls in a sandboxed script) | §8.2 | pi `packages/codemode` |
| P14-06 | TUI plugins with hot reload | §8.4 | opencode `packages/plugin` |
| P14-07 | External coding-agent CLIs as workers behind an A2A card | §8.5 | deepseek-harness |
| P14-08 | Specialised advisor types (Doc B's 13), only if the eval data shows a need | §20.1 | — |
| P14-09 | Per-model edit-strategy switching driven by eval results | §9.3 | — |
