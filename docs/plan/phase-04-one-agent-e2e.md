# P4 — One agent, one task, end to end → **M1**

**TA:** §9 (all), §10.2, §17.1–17.3 (sequential part), §25.2 · **DESIGN:** screens 09 (basic), 10 (basic)
**Exit (M1):** one developer agent takes a hand-written task card, edits in its own worktree, runs tests, and commits with trailers. The integrator probes with `merge-tree` and fast-forwards `integrated`. The TUI shows live tool calls and `+/−` diffs.

| ID | Task | Owner |
|---|---|---|
| P4-01 | `vendor(pi)`: copy `packages/agent/src` (loop, queue, tool types) + the session manager from `coding-agent` | A |
| P4-02 | `harness/loop.ts`: adapted pi agent loop (TUI coupling removed, hook points added) | A |
| P4-03 | `harness/queue.ts`: steering vs follow-up (copied) | A |
| P4-04 | `harness/session/`: JSONL tree sessions with branching and leaf cursor (adapted) | A |
| P4-05 | `harness/middleware/` chain runner + ordering (DeepAgents pattern), with slots M1–M7 from TA §9.1 | A |
| P4-06 | Middleware: `patch-tool-calls`, `instructions+identity`, `prompt-cache breakpoints`, `compaction guard` | A |
| P4-07 | `vendor(opencode)`: copy compaction + worktree + agent-markdown loader files | B |
| P4-08 | `harness/context/compaction.ts` (adapted from OpenCode) | A |
| P4-09 | `harness/hooks.ts`: beforeTool/afterTool/beforeCompaction/onStop (Claude Code pattern, re-implemented) | A |
| P4-10 | `harness/ledger.ts`: NOT_STARTED → IN_FLIGHT (fsync) → COMPLETED/DENIED; append → fsync → ack; separate "model saw" vs "attempts" logs (deepseek-harness pattern) | A |
| P4-11 | `tools/result.ts`: split result `{content, details.unifiedDiff}` (copied from pi) | A |
| P4-12 | Tools `read`, `list`, `glob`, `grep` | A |
| P4-13 | `tools/edit/replace.ts` + `write` with unified-diff generation | A |
| P4-14 | `vendor(oh-my-pi)`: copy hashline edit files → `tools/edit/hashline.ts` with stale-anchor rejection | A |
| P4-15 | `tools/shell.ts`: auto-background after ~5 s, handle, capped output spilled to file (adapted from dsh-superagent) | A |
| P4-16 | Tools `git_status`, `git_diff`, `git_commit` (trailers per §17.3; no push/merge) | A |
| P4-17 | Tool `run_tests`: detects bun/npm/pytest, returns structured per-test results | B |
| P4-18 | `gitops/worktrees.ts` (adapted from OpenCode): create from SHA, list, remove, repair; `.git/info/exclude` | A |
| P4-19 | `gitops`: branches `integrated`, `af/T-xxx-*`, `merge-tree --write-tree` probe, fast-forward, temp-repo tests | A |
| P4-20 | `agents/profile-loader.ts` (copied OpenCode format) + `profiles/developer.md` (TA §10.2) | B |
| P4-21 | `apps/worker`: boots harness from profile, hosts a minimal A2A server via `@a2a-js/sdk`, uses llm proxy mode | A |
| P4-22 | `packages/a2a` minimal: agent card, `SendStreamingMessage` client/server wrapper; daemon dispatches one task | A |
| P4-23 | Daemon: spawn/supervise worker processes (SIGTERM→SIGKILL), mirror tool executions into `tool_executions`, emit `tool.*`/`file.changed`/`git.*` | A |
| P4-24 | Orchestrator stub: a "single task" runner (create worktree → dispatch → request merge → integrator merges) | A |
| P4-25 | TUI components `StreamView`, `DiffView` (unified); basic screens 09 **Agent detail** and 10 **Diff viewer** | B |
| P4-26 | `agileforge task run <card.yaml>` CLI for the demo; fake-provider E2E test in CI | B |
| P4-27 | M1 demo + tag `m1` (PR `phase/04` reviewed by B) | A |
