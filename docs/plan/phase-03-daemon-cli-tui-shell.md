# P3 — Daemon, CLI, TUI shell → **M0**

**TA:** §5, §26, §25.3, §21.1 (basic scan) · **DESIGN:** §3, §4, §9, §10, screen 01
**Exit (M0):** `agileforge doctor` prints the environment report. `agileforged` starts on first use and writes `service.json` (0600, 127.0.0.1, bearer token). The TUI discovers the daemon, connects, shows the Launcher and the live event stream, and resumes after a daemon restart. `llm` streams from Ollama, Gemini and fake through the daemon proxy endpoint.

| ID | Task | Owner |
|---|---|---|
| P3-01 | `vendor(opencode)`: copy `process-daemon` + server bootstrap + client discovery files | B |
| P3-02 | `apps/daemon`: process lifecycle, single-instance lock, `service.json` writer, graceful shutdown | A |
| P3-03 | Daemon HTTP router (Bun.serve) with bearer auth, request logging and the redactor. Every §26 route is stubbed to return `501` | A |
| P3-04 | Implement `GET/POST /projects`, `GET /projects/:id/state`, `/events?after=`, `/stream` (SSE) | A |
| P3-05 | Daemon LLM proxy endpoint `POST /llm/stream` (internal, token-scoped to workers) | A |
| P3-06 | `packages/env` basic scan: OS/arch, shell, git, node/bun, python/uv, docker, gh, package managers, LSPs, disk, RAM, Ollama reachable + models, Gemini key present (name only), graphify | B |
| P3-07 | `GET /env` + `apps/cli`: `agileforge doctor` (table output) and `agileforge daemon start|stop|status` | B |
| P3-08 | `apps/tui` deps: `@opentui/core`, `@opentui/solid`. Spike that it runs in Windows Terminal; record the result in the README (pi-tui fallback decision) | B |
| P3-09 | `tui/connect.ts`: discovery, token, SSE with resume and backoff, `OFFLINE` badge | B |
| P3-10 | `tui/theme/tokens.ts` + `agent-colors.ts` (DESIGN §4.1, §4.2) | B |
| P3-11 | `tui/store/project-store.ts`: snapshot + reducer + `test/reducer.test.ts` with fixtures | B |
| P3-12 | `layout/AppShell, Header, Nav, EventStream, CommandBar` (DESIGN §3) | B |
| P3-13 | Components: `Panel, Table, Badge, ProgressBar` | B |
| P3-14 | Screen 01 **Launcher**: project list, daemon status, empty state, unreachable-daemon state | B |
| P3-15 | `keys/keymap.ts` + `commands.ts` registry (global keys from §5.1; `q` quits the TUI, not the daemon) | B |
| P3-16 | `agileforge` with no args: start the daemon if needed, then open the TUI | B |
| P3-17 | M0 demo script `docs/demos/m0.md`, tag `m0` | A |
