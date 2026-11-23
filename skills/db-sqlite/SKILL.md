---
name: db-sqlite
description: "SQLite schemas and queries: pragmas, migrations with user_version, FTS5, transactions and concurrency."
stack_tags: [sqlite, sql, database, bun-sqlite, better-sqlite3]
required_tools: [read, edit, write, shell, run_tests]
---

# db-sqlite

## When to use
The project stores data in SQLite (embedded app, CLI, tests, edge).

## Rules
1. On open: `PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;`.
2. Migrations are ordered SQL files applied inside one transaction each, tracked with `PRAGMA user_version` (or the project's table).
3. Use `STRICT` tables for new schemas; `INTEGER PRIMARY KEY` for rowid aliases; store times as integer epoch ms or ISO-8601 text, consistently.
4. Always use bound parameters. Wrap multi-statement writes in a transaction.
5. Full-text search with FTS5 (external-content tables kept in sync by triggers).
6. One writer at a time: keep write transactions short; long reads are fine in WAL.

## Testing
- Use an in-memory or temp-file database per test; run migrations from scratch.

## Common mistakes
- Forgetting `foreign_keys=ON` (it is per connection).
- `ALTER TABLE` limits: some changes need the create-copy-drop-rename pattern.
