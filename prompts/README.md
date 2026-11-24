# prompts

Prompt fragments (TA §10.4), composed by `@agileforge/agents` `composeMiddleware`:

- `identity.md` — shared identity, always first in the cache-stable prefix.
- Role bodies live in `profiles/<role>.md` (frontmatter + body), so one file defines a role.
- `modes/*.md` — the 7 mode fragments (meeting, planning, development, debugging, tool-failure, review, integration),
  placed in the volatile suffix so a mode change never invalidates the cached prefix.
  `planning` is plan mode (deepseek-harness pattern): read-only investigation, then `exit_plan_mode(plan)`.
- `ceremonies/*.md` — kickoff debate and document-generation templates (TA §15), see `ceremonies/README.md`.
