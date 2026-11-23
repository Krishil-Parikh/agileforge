# skills

Agent Skills (`<name>/SKILL.md`, Agent Skills format) mounted per agent with progressive disclosure (TA §10.3).

- Frontmatter: `name`, `description` (one line, goes into the startup prompt), `stack_tags` (matched against
  ingestion tags by the Scrum Master), `required_tools`.
- Only the index (name + description) is in the prompt; the body loads when the agent calls `skill_load(name)`.
- Each project pins the skills it uses in `.agileforge/skills.lock` (git blob SHA per SKILL.md). Drift is reported.
- Override order: built-in `skills/` < `~/.agileforge/skills/` < `<repo>/.agileforge/skills/`.

Starter set (13): frontend-react, frontend-nextjs, backend-fastapi, backend-node-hono, db-postgres-migrations,
db-sqlite, devops-docker-compose, devops-github-actions, data-duckdb, ml-pytorch-training, testing-pytest,
testing-playwright, docs-mermaid.
