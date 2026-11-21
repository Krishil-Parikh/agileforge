# P6 — Checkpoints, pause/resume, restart, crash recovery → **M3**

**TA:** §24 (all), §9.4, §11 · **DESIGN:** screens 17, 01 (attention box), §7.2, §8.3
**Exit (M3):** kill the daemon mid-task, restart it, and the project resumes correctly (IN_FLIGHT → OUTCOME_UNKNOWN handled). Restoring an earlier checkpoint creates a new timeline, and the old timeline stays browsable.

| ID | Task | Owner |
|---|---|---|
| P6-01 | `orchestrator`: lifecycle state machine (TA §11 diagram), each transition in one txn, `PhaseRunner` interface (idempotent `run`, `pause`) | A |
| P6-02 | `checkpoints/create.ts`: per worktree temp index → tree → commit → `refs/agileforge/checkpoints/<id>` (TA §24.1 script in TS via execFile), under a repo lock | A |
| P6-03 | `.team-memory` tree OID capture; `VACUUM INTO` DB snapshot; agent cursors; event_seq | A |
| P6-04 | `checkpoints/restore.ts` + `fork.ts`: new `timeline_id`, swap the DB snapshot, reset worktrees, `read-tree` memory, set session leaves (later entries become a dead branch) | A |
| P6-05 | Byte-equal restore test (trees + DB rows) | A |
| P6-06 | Checkpoint hooks at each 📍 transition (project_start, post_ingestion, …, manual) | A |
| P6-07 | Pause/resume: `paused=1` txn, stop outbox dispatch, steering "pause after current tool", manual checkpoint; resume reverses it. Per-agent pause/resume/restart API | A |
| P6-08 | Crash recovery on daemon start: IN_FLIGHT → OUTCOME_UNKNOWN, reconcile worktrees vs agents, release expired leases, resume outbox, recovery summary | A |
| P6-09 | Harness OUTCOME_UNKNOWN handling: file tools compare the post-state hash; shell tools tell the agent "may have run" | A |
| P6-10 | API: `/pause`, `/resume`, `/checkpoints` GET/POST, `/restart {checkpointId}` with discard preview | A |
| P6-11 | CLI: `agileforge pause|resume|restart|checkpoint` | B |
| P6-12 | TUI component `Timeline` + screen 17 **Checkpoint timeline** (forks, inspector, discard summary, typed confirmation) | B |
| P6-13 | Launcher **Attention** box: Recovery required, `R` resume · `T` restart · `I` inspect | B |
| P6-14 | Chaos test: kill -9 the daemon at random points in the M1 E2E 20 times; assert no duplicate side effects | A |
| P6-15 | M3 demo + tag `m3` | A |
