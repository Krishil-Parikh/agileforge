# P1 — Foundation: shared, store, events

**TA:** §6, §23, §25.1, §25.3, dsh-superagent outbox (§8.6)
**Exit:** migrations create the full §23 schema with WAL/FULL/FK pragmas. Events can be appended, read with `after=seq` and fanned out over SSE. Outbox rows are written in the same transaction as state and executed exactly once across a simulated crash (test).

| ID | Task | Owner |
|---|---|---|
| P1-01 | `shared`: ULID ids, clock, `Result<T,E>`, typed error base, `assertNever` | A |
| P1-02 | `store`: `bun:sqlite` open helper with the §23 pragmas, single-writer guard, `tx(fn)` | A |
| P1-03 | `migrations/0001_core.sql`: every table and index from §23, verbatim | A |
| P1-04 | `store`: migration runner (`schema_migrations` table, idempotent) + test | A |
| P1-05 | `store`: typed repositories, one file per table group (projects, agents, sprints/tasks/deps, contracts/leases, meetings/documents, a2a_tasks, tool_executions, approvals, advisor_calls, checkpoints, events, outbox). One commit per 2–3 tables | A |
| P1-06 | `events`: discriminated-union event types for every §25.1 family (`project.*` … `cost.*`) with zod schemas | A |
| P1-07 | `events`: append-only log (`append` in caller's txn, `after(seq)`, `forTimeline`) | A |
| P1-08 | `vendor(dsh-superagent)`: copy outbox/transaction source files | A |
| P1-09 | `events/outbox.ts`: adapted outbox (queued → in_flight → done/dead, `dedupe_key`, backoff, `next_at`) + crash-resume test | A |
| P1-10 | `vendor(opencode)`: copy server event-stream files | B |
| P1-11 | `events/sse.ts`: adapted SSE fan-out with `Last-Event-ID` / `after` resume, heartbeat, backpressure | A |
| P1-12 | Redactor util in `shared` (key/token regexes) used by event append. The final home is `policy` in P5; it is moved there and re-exported | A |
| P1-13 | Tests: schema round-trip, event resume gap, outbox dedupe | A |
