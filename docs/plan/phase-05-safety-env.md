# P5 — Sandbox, policy, approvals, environment → **M2**

**TA:** §21 (all), §22 (all), §8.4 permission rules, §8.7 interrupt_on · **DESIGN:** screens 03, 18, §7.1, §7.2
**Exit (M2):** a write outside the worktree is blocked by the sandbox (tested on Linux CI with `srt` and on Windows with `docker`). A missing tool raises an install/skip approval card. Choosing skip records a degraded mode and re-plans the affected tasks. Workers never hold API keys.

| ID | Task | Owner |
|---|---|---|
| P5-01 | `kernel/capabilities.ts`: minimal `fs`, `shell`, `sandbox` interfaces that tools request (plain DI for now; the registry refactor comes in P12) | A |
| P5-02 | `vendor(sandbox-runtime)`: copy `src/` + LICENSE + NOTICE | A |
| P5-03 | `sandbox/srt.ts`: wrapper with writable = worktree + own private memory + tmp, denied reads (`~/.ssh`, `~/.aws`, other agents' private folders), network allow-list via its proxy | A |
| P5-04 | `sandbox/docker.ts`: container per worker with bind mounts mirroring the srt policy; default on native Windows | A |
| P5-05 | `sandbox/none.ts`: explicit opt-in, emits a warning event (shown red in the TUI) | A |
| P5-06 | Sandbox escape tests (write outside, read `~/.ssh`, network to a non-allow-listed host) | A |
| P5-07 | `vendor(opencode)`: copy the permission rule files → `policy/rules.ts` (allow/ask/deny, wildcards, per-agent overrides) | B (vendor) / A (adapt) |
| P5-08 | `policy/evaluate.ts`: order deny → ask → mode → allow; role tool allow-lists; scope check vs `allowed_paths` | A |
| P5-09 | `policy/approvals.ts`: approval kinds from §21.4, `interrupt_on` per tool, pauses only the asking agent | A |
| P5-10 | Move the redactor into `policy`; redact events, logs and tool output | A |
| P5-11 | Daemon approvals API: `GET /approvals?status=`, `POST /approvals/:id` (approve/reject/answer) | A |
| P5-12 | `env/recipes/`: install recipes per OS (winget/choco, brew, apt, official scripts) for git, node, bun, python/uv, docker, gh, LSPs, graphify, duckdb, ollama | B |
| P5-13 | `env/needs.ts`: compare scan against needs from stack tags, TA doc and task cards | B |
| P5-14 | `env/install.ts`: run in a visible streamed pane, verify, try the next recipe (max 2) | B |
| P5-15 | `env/degraded.ts`: modes `no_docker`, `no_network_install`, `no_gpu`, `no_lsp:<lang>`, `no_graphify`, `no_browser`, **`no_embeddings`** (keyword + graph retrieval only; offers "pull nomic-embed-text" or "download local model" as install recipes), each with a re-plan rule; blocked tasks get a reason | B |
| P5-16 | Orchestrator `Preflight` phase runner | A |
| P5-17 | TUI `ApprovalCard` + screen 18 **Approvals**; header ⚑ count; toast + bell for blocking items (quiet-by-default pattern) | B |
| P5-18 | TUI screen 03 **Environment preflight** (install/skip/manual/custom/re-check, streamed install pane) | B |
| P5-19 | M2 demo + tag `m2` | A |
