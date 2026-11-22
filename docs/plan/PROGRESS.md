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
| P7 Ingestion & memory | 🔁 reopened → `phase/07b-graphify` (own Graphify port) | ingest pipeline (stack, **our own Graphify port** `packages/graphify`, DuckDB datasets, docs), dual memory (FTS5+vectors, RRF, budgeted pack, promotion, router), isolation tests, lifecycle driver, wizard/ingestion/memory/graph screens |
| P8–P14 | ⏳ not started | see phase files |

Resume: after P7 merges (tag `m4`), branch `phase/08-team-kickoff-docs` from main and start at P8-01.
