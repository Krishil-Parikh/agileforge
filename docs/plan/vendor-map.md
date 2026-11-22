# Vendor Map — what gets cloned and copied from which harness

Everything below was checked on 2026-11-21 with `gh api`. All of these repos exist and their licences allow copying.

| Local dir | Upstream repo | Default branch | Licence | Clone at |
|---|---|---|---|---|
| `vendor/pi/` | `earendil-works/pi` (formerly badlogic/pi-mono) | `main` | MIT | P0, pinned SHA |
| `vendor/oh-my-pi/` | `can1357/oh-my-pi` | `main` | MIT | P0 |
| `vendor/opencode/` | `anomalyco/opencode` (formerly sst/opencode) | `dev` | MIT | P0 |
| `vendor/deepseek-harness/` | `deepseek-ai/deepseek-harness` | `master` | MIT | P0 |
| `vendor/dsh-superagent/` | `deepseek-ai/dsh-superagent-prototype` | `main` | MIT (verified, so the TA's "check licence" is resolved) | P0 |
| `vendor/deepagents/` | `langchain-ai/deepagentsjs` | `main` | MIT | P0 |
| `vendor/sandbox-runtime/` | `anthropics/sandbox-runtime` | `main` | Apache-2.0 (keep NOTICE, mark changed files) | P0 |
| `packages/graphify/` (TypeScript **port**) | `Graphify-Labs/graphify` | `3671f31` | Apache-2.0 / MIT | P7: our own Graphify. `ids`, `detect`, `extractors/engine` + `extract`, `build` + resolution, `cluster`, `analyze`, `report`, `export.to_json`, `serve` (MCP), `cache` and `llm` were ported module by module (map in `packages/graphify/README.md`); it can't be copied verbatim because upstream is Python |
| *(npm dependencies, not copied)* | `@a2a-js/sdk`, `@opentui/core`, `@opentui/solid`, `@duckdb/node-api`, `sqlite-vec`, `zod`, `@google/genai`, `ollama` | — | — | as needed |

Claude Code / the Claude Agent SDK are **not** copied (proprietary). Only public formats and ideas are used: hooks, `SKILL.md`, ordered permission evaluation and output sanitising.

## Mechanics

1. `scripts/vendor-sync.ts` clones every repo above into `.upstream/<name>/`, which is gitignored and never committed. It checks out the SHA from `vendor/upstream.lock.json` and prints a diff whenever upstream has moved.
2. The units listed below are copied verbatim into `vendor/<name>/<same relative path>`, together with the upstream `LICENSE` (and `NOTICE` for Apache).
3. Commit with the account that owns the vendor dir: `vendor(pi): copy packages/ai/src @ <sha>`.
4. A separate commit wraps or adapts the code in `packages/*`. Changed files get a header `// Adapted from <repo>@<sha>:<path> — <what changed>`.
5. Each copied unit gets a row in `vendor/PROVENANCE.md` (TA §8.1 format). `THIRD_PARTY_NOTICES.md` at the repo root lists every licence.

## Copy list (per TA §7.4 and §8.2–8.8)

The source paths come from the top-level package layout seen today. The exact files are confirmed against the pinned SHA when each phase starts. If a feature lives somewhere else, the PROVENANCE row records the real path.

### Pi — `earendil-works/pi` (packages: `agent ai chord codemode coding-agent durable env evals mcp schema telemetry tui`)

| Feature | Source | Decision | Target | Phase |
|---|---|---|---|---|
| Unified LLM API, provider adapters, model catalog, handoff, cost | `packages/ai/src` | Copy | `vendor/pi/ai` → wrapped by `packages/llm` | P2 |
| Agent loop with tool calling + state | `packages/agent/src` (agent-loop) | Adapt | `packages/harness/src/loop.ts` | P4 |
| Split tool result (model text vs UI details) | `packages/agent` / `coding-agent` tool types | Copy | `packages/tools/src/result.ts` | P4 |
| Tree-structured JSONL sessions with branching | `packages/coding-agent` session manager | Adapt | `packages/harness/src/session/` | P4 |
| Steering vs follow-up queues | `packages/agent` | Copy | `packages/harness/src/queue.ts` | P4 |
| MCP client | `packages/mcp` | Adapt | `packages/tools/src/mcp/` | P7 |
| Skills with progressive disclosure | `packages/coding-agent` skills | Copy | `packages/agents/src/skills.ts` | P8 |
| `AGENTS.md` instructions loader | `packages/coding-agent` | Copy | `packages/agents/src/instructions.ts` | P8 |
| Durable ordering rules (write → fsync → ack) | `packages/durable` | Pattern | `packages/harness/src/ledger.ts` | P4 |
| `pi-tui` renderer | `packages/tui` | Option (fallback only) | `apps/tui` fallback adapter | P12 if needed |
| Codemode | `packages/codemode` | Skip v1 | — | P14 |

### Oh-My-Pi — `can1357/oh-my-pi` (packages: `agent ai catalog coding-agent natives …`)

| Feature | Source | Decision | Target | Phase |
|---|---|---|---|---|
| Hashline edits with stale-anchor rejection | `packages/coding-agent` edit tools | Copy | `packages/tools/src/edit/hashline.ts` | P4 |
| Role-based model routing, advisor wiring | `packages/ai` / `packages/catalog` | Pattern/Adapt | `packages/llm/src/routing/` | P2 |
| LSP: diagnostics, definition, references, rename | `packages/coding-agent` lsp | Adapt | `packages/tools/src/lsp/` | P10 |
| Advisor model | `packages/coding-agent` advisor | Adapt | `packages/agents/src/advisor/` | P11 |
| Subagents / task splitting | `packages/agent` | Pattern | `packages/harness/src/subagent.ts` | P11 |
| Merge-conflict helpers | `packages/coding-agent` | Adapt | `packages/gitops/src/conflicts.ts` | P10 |
| AST edits | `packages/coding-agent` | Adapt v2 | `packages/tools/src/edit/ast.ts` | P14 |
| DAP debugger | `packages/coding-agent` | Skip v1 | `packages/tools/src/dap/` | P14 |
| Rust natives | `packages/natives` | Skip | — | — |

### OpenCode — `anomalyco/opencode` (packages: `core server cli tui sdk session-ui process-daemon plugin …`)

| Feature | Source | Decision | Target | Phase |
|---|---|---|---|---|
| Background server + thin client, `service.json` discovery | `packages/process-daemon`, `packages/server`, `packages/client` | Adapt | `apps/daemon`, `apps/tui/src/connect.ts` | P3 |
| Provider config + credential loading | `packages/core` auth/provider | Adapt | `packages/llm/src/auth/keys.ts` | P2 |
| Permission rules allow/ask/deny with wildcards | `packages/core` permission | Copy | `packages/policy/src/rules.ts` | P5 |
| Agents as markdown + frontmatter | `packages/core` agent loader | Copy | `packages/agents/src/profile-loader.ts` | P4 |
| Session compaction | `packages/core` session | Adapt | `packages/harness/src/context/compaction.ts` | P4 |
| Worktree API | `packages/core` worktree | Adapt | `packages/gitops/src/worktrees.ts` | P4 |
| Server → client event streaming | `packages/server` | Adapt | `packages/events/src/sse.ts` | P1 |
| OpenTUI usage patterns (theme, layout) | `packages/tui`, `packages/theme` | Copy/depend | `apps/tui` | P3, P12 |
| TUI plugins hot reload | `packages/plugin` | Skip v1 | — | P14 |

### DeepSeek Harness — `deepseek-ai/deepseek-harness`

| Feature | Decision | Target | Phase |
|---|---|---|---|
| "Provider is a plugin" registration | Adapt | `packages/llm/src/providers/provider.ts` + registry | P2 |
| Separate log of "what the model saw" vs failed attempts | Pattern | `packages/harness/src/ledger.ts` | P4 |
| Plan mode | Pattern | `prompts/modes/planning.md` + harness flag | P8 |
| Presets (plugin bundles) | Adapt | `profiles/presets/` | P12 |
| Plugin registry + capability interfaces (swap sandbox → shell/PTY/LSP move with it) | Adapt | `packages/kernel/src/registry.ts`, `capabilities.ts` | **P12** (last, per TA §8.10) |
| External coding agents as workers | Skip v1 | — | P14 |

### dsh-superagent — `deepseek-ai/dsh-superagent-prototype` (`src/`, `prompts/`, `skills/`)

| Feature | Decision | Target | Phase |
|---|---|---|---|
| Single-transaction state change + after-commit outbox | Adapt | `packages/events/src/outbox.ts` | P1 |
| Mutually exclusive ticket stages with precedence | Adapt | `packages/scheduler/src/stages.ts` | P9 |
| Auto-background long shell commands | Adapt | `packages/tools/src/shell.ts` | P4 |
| Reserved human concurrency slot | Pattern | `packages/scheduler` | P10 |
| Quiet-by-default notifications | Pattern | `apps/tui` attention queue | P5 |

### DeepAgents JS — `langchain-ai/deepagentsjs` (`libs/deepagents`)

| Feature | Decision | Target | Phase |
|---|---|---|---|
| `CompositeBackend` path-prefix routing | Adapt | `packages/memory/src/router.ts` | P7 |
| Route-scoped filesystem permissions | Adapt | `packages/policy` | P7 |
| Middleware pipeline + ordering (cache-stable first) | Pattern | `packages/harness/src/middleware/` | P4 |
| Patch dangling tool calls | Pattern (copy logic if small) | `middleware/patch-tool-calls.ts` | P4 |
| Prompt-caching middleware placement | Pattern | `packages/llm/src/caching/prompt-cache.ts` | P2 |
| Human-in-the-loop `interrupt_on` | Pattern | `packages/policy/src/approvals.ts` | P5 |

### Anthropic sandbox-runtime — `anthropics/sandbox-runtime` (`src/sandbox`, `src/utils`, `proxy-*.ts`)

| Feature | Decision | Target | Phase |
|---|---|---|---|
| OS-level fs + network restrictions, network proxy | Copy (Apache-2.0) | `vendor/sandbox-runtime/` wrapped by `packages/sandbox/src/srt.ts` | P5 |
