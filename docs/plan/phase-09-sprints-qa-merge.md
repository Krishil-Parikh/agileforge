# P9 — Sprints, ceremonies, QA gate, merge queue → **M6**

**TA:** §16.1–16.3, §16.6, §16.7, §17.2, §19.1 · **DESIGN:** screens 08, 11, 12, 13, 14 (QA part)
**Exit (M6):** a 2-sprint project with 1 dev + QA. Standup, review, retro and grooming docs are written. `integrated` stays green throughout, because QA tests the candidate before `integrated` moves.

| ID | Task | Owner |
|---|---|---|
| P9-01 | `agile/backlog.ts`: PRD → epics → stories → task cards (§16.1 YAML, zod-validated) | B |
| P9-02 | `scheduler/dag.ts`: DAG from `depends_on`, cycle detection, ready set | A |
| P9-03 | `vendor(dsh-superagent)`: copy ticket-stage files → `scheduler/stages.ts` (exactly one stage per task, §16.6 precedence) | A |
| P9-04 | `agile/planner.ts`: capacity from velocity history, `sprint_plan` approval, editable plan | B |
| P9-05 | `gitops/merge-queue.ts`: one-at-a-time, merge-tree probe, candidate branch `af/qa/candidate-NNNN`, fast-forward on pass, reopen on fail (debugging mode), notify parallel agents | A |
| P9-06 | Outbox kinds `git_merge`, `graph_refresh`, `notify`; post-merge Graphify incremental refresh + checkpoint `task_merged` | A |
| P9-07 | `qa/runner.ts`: full suite + acceptance tests + contract tests on the candidate; structured results; `qa.*` events | B |
| P9-08 | QA agent writes acceptance tests first in a `qa/` lane; `test_oracle_change` approval when it edits existing expectations | B |
| P9-09 | Flaky policy: re-run once → mark `flaky` → open a fix task | B |
| P9-10 | `agile/ceremonies/standup.ts`: trigger every k merged tasks / t minutes / on demand; structured schema; `no_update`; `standups/standup-M.md`; checkpoint | B |
| P9-11 | `review.ts` (demo results, REQ coverage, deferred list from degraded modes), `retro.ts` (team agreements fed back into prompts), `grooming.ts` | B |
| P9-12 | Phase runners SprintPlanning, SprintActive, SprintReview, Retro with timebox | A |
| P9-13 | Task control API: reassign / cancel / retry (fresh session); `/tasks`, `/git` | A |
| P9-14 | TUI `DagView` + screen 08 **Mission control** (tiles, team table, sprint DAG, inspector) | B |
| P9-15 | TUI screen 11 **Sprint board** (kanban / DAG / list, planning edit `<`/`>`, r/x/R/n) | B |
| P9-16 | TUI screen 12 **Standup & meetings** (per-ceremony columns, restart-from-meeting `t`) | B |
| P9-17 | TUI screen 13 **Git & integration** (integrated health, worktrees behind ⚠, queue, conflicts, shadow refs) | B |
| P9-18 | TUI screen 14 **QA** part (runs, latest failure, flaky list) | B |
| P9-19 | M6 golden run (small greenfield CLI app) + tag `m6` | A |
