# profiles

Agent role profiles: markdown files with YAML frontmatter (OpenCode format, TA §10.2). One file per role.

| File | Role | Model profile | Writes |
|---|---|---|---|
| `scrum-master.md` | Scrum Master (chair, backlog, talks to the SME) | `cheap` | nothing |
| `architect.md` | Architect (architecture, TA/DESIGN, contracts) | `architect` | docs only (via the daemon) |
| `judge.md` | Judge of debates | `judge` | nothing |
| `developer.md` | Developer (1–4, own worktree) | `dev` | code in its task's allowed paths |
| `qa.md` | QA (tests, gates integrated states) | `dev` | test files only |
| `verifier.md` | Verifier (PRD vs real behaviour) | `judge` | nothing |
| `advisor.md` | Advisor (on demand, stronger model) | `advisor` | nothing |

Bodies are templates (`{{agent.display_name}}`, `{{agent.id}}`, `{{project.name}}`). `presets/` (P12) holds plugin bundles.
