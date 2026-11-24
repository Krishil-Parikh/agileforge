---
name: data-duckdb
description: "Analyse and transform CSV/Parquet/JSON datasets with DuckDB SQL: profiling, joins, aggregation and exports."
stack_tags: [duckdb, csv, parquet, data, sql, analytics, pandas]
required_tools: [read, dataset_query, shell, write]
---

# data-duckdb

## When to use
The task reads, profiles or transforms tabular data files, or answers questions about project datasets.

## Rules
1. Query files in place: `SELECT * FROM 'data/*.parquet'`, `read_csv_auto('file.csv')`. Don't load whole files into Python first.
2. Start with a profile: `DESCRIBE`, `SUMMARIZE`, row counts, null counts and distinct counts per key column.
3. Always `LIMIT` exploratory queries; aggregate before returning large results.
4. Make types explicit in pipelines (`CAST`, `TRY_CAST` with a count of failures) instead of trusting inference.
5. Joins: check key uniqueness on both sides first (`COUNT(*)` vs `COUNT(DISTINCT key)`) to avoid fan-out.
6. Write outputs with `COPY (...) TO 'out.parquet' (FORMAT parquet)`; keep raw data read-only.
7. Cite dataset profiles as evidence (`dataset:<name>`) in meetings and docs.

## Testing
- Small fixture files checked into tests; assert row counts and key aggregates.

## Common mistakes
- Comparing timestamps across time zones without `AT TIME ZONE`.
- Silent duplicate rows from many-to-many joins.
