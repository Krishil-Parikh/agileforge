# P7 — Intake, ingestion, dual memory → **M4**

**TA:** §12, §13, §8.9 · **DESIGN:** screens 02, 04, 15, 16
**Exit (M4):** point AgileForge at a real repo. The graph is built, a memory pack is retrieved per task within its token budgets, and private memory is isolated (a test proves another agent can't read it, through either policy or sandbox).

| ID | Task | Owner |
|---|---|---|
| P7-01 | `ingest/repo.ts`: GitHub clone / local in-place vs isolated / greenfield `git init`; `integrated` branch; `.agileforge/` + `.team-memory/` skeleton (TA §12.2) | B |
| P7-02 | `ingest/stack.ts`: detect languages, frameworks, tests, CI, DB → `stack_tags` | B |
| P7-03 | `vendor(pi)`: copy `packages/mcp` → `tools/mcp/` client (adapted) | A |
| P7-04 | `ingest/graphify.ts`: run the Graphify CLI (`uv tool install`), store `graph.json` + `GRAPH_REPORT.md`, start its MCP server; incremental re-run after merges | B |
| P7-05 | `no_graphify` fallback: tree-sitter symbol index (web-tree-sitter) | B |
| P7-06 | Tools `graph_query`, `graph_neighbors`, `graph_path` via MCP; grep-outside-lease hint (§9.3) | A |
| P7-07 | `ingest/datasets.ts`: DuckDB `DESCRIBE`/`SUMMARIZE` → `.team-memory/datasets/<name>.md`; sampling for big files; tool `dataset_query` (read-only) | B |
| P7-08 | `ingest/docs.ts`: PDF/MD/DOCX/TXT/images/SQL/OpenAPI → `sources/`, heading chunker (~800 tokens); docs semantic pass via `llm` `cheap` | B |
| P7-09 | `memory` store: `project_memory.sqlite` with FTS5 (always) + `sqlite-vec` (only when an embedder exists); each vector row stores `embed_model` + `dim`; embeddings through `llm.embed` | B |
| P7-09b | Background re-embed job when the active embedder changes or first appears; search uses only current-model vectors until it completes | B |
| P7-10 | `vendor(deepagents)`: copy `CompositeBackend` + fs-permission files | B |
| P7-11 | `memory/router.ts`: `/workspace`, `/project-memory` (writes → proposals), `/private` (owner only); policy prefix rules | B |
| P7-12 | Vault: frontmatter schema, `index.md` + `hot.md` generators, zero-LLM vault linter | B |
| P7-13 | `memory/retrieve.ts`: graph-first + hybrid FTS/vector with RRF (top 8) + private notes. Under `no_embeddings`: FTS5 BM25 with query expansion (symbol names from the graph, identifier splitting) gets the vector leg's budget. Tests run in both modes | B |
| P7-14 | `memory/pack.ts`: per-section token budgets; middleware slot 5 "memory injection" | B (pack) / A (middleware) |
| P7-15 | `memory/promote.ts`: dedupe, conflict check, auto-accept for qa_verified/ast_extracted, SM review otherwise, quarantine for external sources, `superseded_by` | B |
| P7-16 | Tools `memory_search`, `memory_read`, `memory_note`, `memory_propose` | A |
| P7-17 | Private memory isolation tests (policy + sandbox) | A |
| P7-18 | Orchestrator `Ingesting` phase runner + `ingest.completed` + checkpoint `post_ingestion` | A |
| P7-19 | TUI screen 02 **New project wizard** (6 steps, `$EDITOR`, file picker, live URL check, detect preview) | B |
| P7-20 | TUI screen 04 **Ingestion** (pipeline bars, graph summary, dataset profile) | B |
| P7-21 | TUI screen 15 **Memory explorer** (search, note + history, vault tree with 🔒 private, promotion queue, linter) | B |
| P7-22 | TUI `GraphView` + screen 16 **Knowledge graph** (4 views, layered layout, ~20-node cap, path/neighbours/find) | B |
| P7-23 | API `/memory/search`, `/graph/query`; M4 demo + tag `m4` | A |
