---
name: db-postgres-migrations
description: "PostgreSQL schema changes through versioned migrations: DDL, indexes, constraints, zero-downtime patterns."
stack_tags: [postgres, postgresql, sql, migrations, alembic, prisma, drizzle, database]
required_tools: [read, edit, write, shell, run_tests]
---

# db-postgres-migrations

## When to use
The task changes tables, columns, indexes or constraints in PostgreSQL.

## Rules
1. Every schema change is a new migration file in the project's tool (Alembic, Prisma, Drizzle, Knex, plain SQL). Never edit an applied migration.
2. Each migration has a working down/rollback, or states why it cannot.
3. Primary keys: `bigint generated always as identity` or `uuid`; foreign keys always have an index and an explicit `ON DELETE` rule.
4. Add `NOT NULL` columns in three steps on large tables: add nullable, backfill, then set `NOT NULL`. Create big indexes `CONCURRENTLY`.
5. Use `timestamptz`, `numeric` for money, `text` instead of `varchar(n)` unless the limit is a real rule.
6. Keep the TECHNICAL_APPROACH DDL in sync: the schema in docs and the migrations must describe the same tables.

## Testing
- Apply all migrations to an empty database, then roll the last one back and forward again.
- Repository tests run against a real Postgres (container or the project's test DB), not mocks.

## Common mistakes
- Renaming a column in one step while old code still reads it.
- Missing index on the foreign key side of a join.
