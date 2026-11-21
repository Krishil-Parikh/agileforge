-- 0002: raw wizard input per project (documents, datasets, constraints, budget) kept verbatim for re-ingestion.
CREATE TABLE IF NOT EXISTS project_inputs (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
);
