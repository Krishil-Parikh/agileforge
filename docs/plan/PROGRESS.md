# Build progress

| Phase | Status | Notes |
|---|---|---|
| P0 Bootstrap | ✅ done (tag `p0`) | private repo, collaborator, two-account commits, CI (ubuntu + windows), 7 upstreams pinned |
| P1 Foundation | ✅ done | shared, store (§23 schema), events (log, SSE, outbox) |
| P2 llm | ✅ done (tag `p2`) | vendored pi-ai; Ollama + Gemini + fake; routing, budgets, structured, embedding fallback chain, proxy mode |
| P3 Daemon/CLI/TUI shell | ✅ done (tag `m0`) | agileforged + service.json, `agileforge doctor`, OpenTUI launcher (Bun ≥ 1.4.5 required) |
| P4 One agent E2E | 🚧 in progress on `phase/04-one-agent` | upstream units vendored (pi agent loop/session/tools, oh-my-pi hashline, opencode compaction/worktree/agent loader, dsh background executor). Next: kernel caps → tools → harness loop/ledger → gitops worktrees/integrator → worker + A2A → single-task runner → M1 demo |
| P5–P14 | ⏳ not started | see phase files |

Resume: `git checkout phase/04-one-agent`, start at P4-02 (harness loop) — vendored sources are under `vendor/`.
