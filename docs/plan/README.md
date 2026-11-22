# AgileForge — Phased Build Plan

This plan builds **all of AgileForge v1**, as described in `../technical_approach.md` (TA) and `../design.md` (DESIGN), not just an MVP. Phases follow the TA roadmap (§28, M0–M9). Three phases are added around it: repo bootstrap and vendoring (P0), release hardening (P13), and a stretch phase (P14) for the items the TA itself defers past v1.

> There is no separate PRD file in `agileforge-docs/`. This plan treats `design.md` as the product spec (screens, flows, acceptance criteria §13) and `technical_approach.md` as the engineering spec.

## Rules this plan follows

| # | Rule | Where it's enforced |
|---|---|---|
| R1 | **Follow the TA.** Module layout (§6), dependency directions (§6.3), copy order (§8.10) and milestone exit criteria (§28) are fixed. Any deviation goes in the "Deviations" table below before it happens. | Every phase |
| R2 | **Small commits, every commit pushed.** One checklist item = one commit (sometimes 2–3). `git push` follows each commit, or each small group if CI is slow. No commit mixes vendoring with our own code. | [`commit-protocol.md`](./commit-protocol.md) |
| R3 | **Private repo, two committers.** `Krishil-Parikh` owns the private repo `agileforge`. `krishamaisheri` is added as a collaborator. Commits alternate between both accounts by package ownership. | [`commit-protocol.md`](./commit-protocol.md) |
| R4 | **LLM providers for now: Ollama + Gemini** (plus the `fake` provider for tests). Every provider stays a single file in `packages/llm/src/providers/`, so others can be added later without touching the rest. | [`phase-02-llm.md`](./phase-02-llm.md) |
| R5 | **Real copy from the harnesses.** Each upstream repo is cloned at a pinned commit, and the needed files are copied verbatim into `vendor/<source>/` (licence kept). Only then are they wrapped or adapted in `packages/*`. Every copied unit gets a `vendor/PROVENANCE.md` row. "Pattern" items (Claude Code ideas) are re-implemented, never copied. | [`vendor-map.md`](./vendor-map.md) |
| R6 | **One LLM folder.** Only `packages/llm` (and `vendor/pi`) may import a provider SDK or call a model endpoint. Enforced by dependency-cruiser plus `boundary.test.ts` from P0/P2 onward. | CI |
| R7 | **A phase is done only when its exit demo works and CI is green.** | Phase files |

## Phase index

| Phase | File | TA milestone | Outcome |
|---|---|---|---|
| P0 | [phase-00-bootstrap.md](./phase-00-bootstrap.md) | — | Private repo, collaborator, two-account commits, monorepo skeleton, CI, all upstreams cloned and pinned |
| P1 | [phase-01-foundation.md](./phase-01-foundation.md) | M0 (part) | `shared`, `store` (full §23 schema), `events` (log, SSE, outbox) |
| P2 | [phase-02-llm.md](./phase-02-llm.md) | M0 (part) | `packages/llm` on vendored `pi-ai`: Ollama, Gemini, fake, routing, budgets, embeddings, proxy mode |
| P3 | [phase-03-daemon-cli-tui-shell.md](./phase-03-daemon-cli-tui-shell.md) | **M0 exit** | Daemon + `service.json`, CLI `doctor`, TUI connects and shows live events |
| P4 | [phase-04-one-agent-e2e.md](./phase-04-one-agent-e2e.md) | **M1 exit** | Worker harness (pi-agent-core loop), tools, ledger, worktrees, integrator. One dev agent ships a task end to end |
| P5 | [phase-05-safety-env.md](./phase-05-safety-env.md) | **M2 exit** | Sandbox (srt/docker/none), policy, approvals, redaction, env preflight, installers, degraded modes |
| P6 | [phase-06-durability.md](./phase-06-durability.md) | **M3 exit** | Checkpoints, pause/resume, fork restart, crash recovery |
| P7 | [phase-07-ingestion-memory.md](./phase-07-ingestion-memory.md) | **M4 exit** | Intake wizard, repo normalise, Graphify, DuckDB, doc index, dual memory, retrieval packs |
| P8 | [phase-08-team-kickoff-docs.md](./phase-08-team-kickoff-docs.md) | **M5 exit** | Complexity score, roster, skills, modes, debate + judge, PRD/TA/DESIGN generation, SME review |
| P9 | [phase-09-sprints-qa-merge.md](./phase-09-sprints-qa-merge.md) | **M6 exit** | Backlog, sprint planner, DAG, stages, merge queue with candidate QA, all ceremonies |
| P10 | [phase-10-parallel-contracts-a2a.md](./phase-10-parallel-contracts-a2a.md) | **M7 exit** | Parallel devs, leases, contracts ledger, full A2A router, LSP tools, conflict resolution |
| P11 | [phase-11-verifier-advisor-supervisor.md](./phase-11-verifier-advisor-supervisor.md) | **M8 exit** | Verifier + RTM, advisor, supervisor detectors, subagents |
| P12 | [phase-12-full-tui-polish.md](./phase-12-full-tui-polish.md) | **M9 (part)** | All 21 DESIGN screens, themes, accessibility, responsive layout, telemetry/OTel, kernel plugin registry refactor |
| P13 | [phase-13-evals-release.md](./phase-13-evals-release.md) | **M9 exit** | Golden-project evals nightly, OS matrix, docs, `v1.0.0` |
| P14 | [phase-14-stretch-v2.md](./phase-14-stretch-v2.md) | post-v1 | Items the TA marks "Skip (v1)" or "v2": AST edits, DAP, codemode, more providers, etc. |

```mermaid
flowchart LR
    P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7 --> P8 --> P9 --> P10 --> P11 --> P12 --> P13 -.-> P14
```

TUI screens are built in the phase that produces their data, not all at the end. P12 only finishes the remaining screens and polishes everything.

## Deviations from the TA (decided up front)

| TA says | Plan does | Why |
|---|---|---|
| Example profiles use Anthropic/OpenAI/OpenRouter | Profiles map onto **Ollama + Gemini** only (see P2 `llm.yaml`). The judge uses Gemini while debaters use Ollama, which still meets "judge is a different model family" (§15.1) | User instruction R4 |
| `srt` is the default sandbox | `srt` stays the default **on all three OSes**. On Windows, sandbox-runtime now ships an alpha native backend (`srt-win`: a dedicated `srt-sandbox` account, a WFP egress fence and a write-restricted token) that needs a one-time elevated `windows-install`. That install is offered as an `env_install` approval. If it is declined, the fallback is `docker` when the Docker daemon is running, and otherwise an explicit red `none` plus a `no_sandbox` degraded mode | Found when vendoring sandbox-runtime in P5 (upstream `src/sandbox/windows-sandbox-utils.ts`). The original plan assumed there was no Windows backend |
| `embed` profile → local ONNX bge-small | `embed` is a **fallback chain**: Ollama embed model (if one is pulled) → Gemini `gemini-embedding-001` (if a key is set) → in-process ONNX `bge-small-en-v1.5` via transformers.js (~35 MB download, asked once through an `env_install` approval) → **`no_embeddings` degraded mode**, where retrieval runs on FTS5 keyword search plus the code graph only | No embedding model is installed today. Memory must still work with zero embedders, and it must never crash because one is missing (P8 "fail soft") |
| Graphify is installed with `uv tool install` and called as a CLI + MCP server (§12.4) | **AgileForge ships its own Graphify**: `packages/graphify`, a TypeScript port of Graphify-Labs/graphify (pinned `3671f31`, Apache-2.0/MIT). It keeps the same pipeline (detect → tree-sitter extract → build → cluster → analyze → report → `graph.json` → MCP server), node IDs, confidence rules, `GRAPH_REPORT.md` format, query scoring and MCP tool names. Clustering uses the networkx Louvain fallback Graphify itself uses, because Leiden/graspologic has no JS build. There is no external CLI or Python dependency; `no_graphify` now only means the built-in build failed | User instruction (P7 review): "make our own Graphify" from its code, per R5. The installed Graphify CLI had no headless `extract`, and an external Python tool is a fragile dependency |
| Repo name "agileforge" is a codename | Repo is `Krishil-Parikh/agileforge` (private) | Default; rename freely |

## Prerequisites the user must provide

- `GEMINI_API_KEY` in the environment (only the daemon reads it, §22.3).
- Ollama running (`ollama serve`) with a coding model pulled. The model size is picked in P0 from available RAM/VRAM: `qwen2.5-coder:7b` / `14b` / `32b`. **No embedding model is required.** If none is found, the embedding fallback chain (see Deviations) picks the next option automatically.
- `krishamaisheri` accepts the collaborator invite. P0 does this automatically through that account's `gh` token, which is already logged in on this machine.

## Not applicable here

`C:\Users\krish\Downloads\CLAUDE.md` describes a different project (ChainScope). Its rules (FastAPI, Neo4j, `claude-sonnet-4` only) do not apply to AgileForge. In P0 the new repo gets its own `CLAUDE.md` / `AGENTS.md`, which take precedence inside it.
