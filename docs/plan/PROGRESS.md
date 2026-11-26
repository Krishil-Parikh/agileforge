# Build progress

| Phase | Status | Notes |
|---|---|---|
| P0 Bootstrap | ✅ done (tag `p0`) | private repo, collaborator, two-account commits, CI (ubuntu + windows), 7 upstreams pinned |
| P1 Foundation | ✅ done | shared, store (§23 schema), events (log, SSE, outbox) |
| P2 llm | ✅ done (tag `p2`) | vendored pi-ai; Ollama + Gemini + fake; routing, budgets, structured, embedding fallback chain, proxy mode |
| P3 Daemon/CLI/TUI shell | ✅ done (tag `m0`) | agileforged + service.json, `agileforge doctor`, OpenTUI launcher (Bun ≥ 1.4.5 required) |
| P4 One agent E2E | ✅ done (tag `m1`, PR #1 merged by krishamaisheri) | harness, tools, gitops, a2a, worker, supervisor, integrator; live Ollama runs found and fixed 4 bugs (fetch timeout, session bleed between tasks, greenfield runner detection, 500 on bad YAML) |
| P5 Safety & env | ✅ done (tag `m2`, PR #2) | policy, sandbox (srt/docker/none + real probe), approvals, preflight, degraded modes, Approvals/Environment screens |
| P6 Durability | ✅ done (tag `m3`, PR #3) | checkpoints (byte-equal fork), lifecycle, pause/resume, crash recovery, timeline screen, chaos test |
| P7 Ingestion & memory | ✅ done (tag `m4`, PRs #4 + #5 own Graphify) | ingest pipeline (stack, **our own Graphify port** `packages/graphify`, DuckDB datasets, docs), dual memory (FTS5+vectors, RRF, budgeted pack, promotion, router), isolation tests, lifecycle driver, wizard/ingestion/memory/graph screens |
| P8 Team, kickoff, docs | ✅ done (tag `m5`, PR #6 merged by krishamaisheri) | skills/profiles, complexity+roster gate, **meeting engine + kickoff debate + judge + deadlock approvals + ADRs** (`packages/agile`), **PRD/TA/DESIGN generation + mermaid + consistency + versions/review** (`packages/docs`), team/meetings/documents APIs (`apps/daemon`), TeamForming/Kickoff/DocsDraft/SMEReview runners (`orchestrator`), TUI screens 05/06/07, recorded M5 golden run |
| P9 Sprints, QA, merge | ✅ done (tag `m6`, PR #7) | backlog/DAG/planner (`agile`, `scheduler`), **ticket stages copied+adapted from dsh-superagent** (`vendor/dsh-superagent/src/core/stage.ts` @ 8c32a9d → `scheduler/stages.ts`), merge queue + outbox effects + `task_merged` (`gitops`/`orchestrator`), candidate gate + flaky policy (`qa`), QA-first acceptance + oracle guard (`agents`/worker), standup/review/retro/grooming ceremonies, 4 sprint runners, task-control API, TUI screens 08/11/12/13/14, M6 golden run |
| P10 Parallel, contracts, A2A | ✅ done (tag `m7`) | path leases + lease gate, commitment ledger + 5 checkers + contract tools + 3-round negotiation, **contract sync review** (TA §16.7), parallel gate counting running tasks + lane/busy-aware seats, A2A router + §18.2 ops (INPUT/AUTH_REQUIRED → approvals, referenceTaskIds, SubscribeToTask re-attach), heads-up fan-out + live notices + pre-merge rebase, **oh-my-pi LSP module + conflict-detect + non-interactive env vendored and adapted** (`tools/lsp`, `gitops/conflicts.ts`), zero-new-diagnostics commit gate, integration mode, commits confined to leases, TUI lanes/contract edges/inspector, M7 golden run (real FastAPI + React client, 2 devs in parallel) |
| P11–P14 | ⏳ not started | see phase files |

Resume: after P10 merges (tag `m7`), branch `phase/11-verifier-advisor-supervisor` from main and start at P11-01 (RTM + verifier already drafted). Live M5/M6 runs still need GEMINI_API_KEY + Ollama (skipped in CI by design).
