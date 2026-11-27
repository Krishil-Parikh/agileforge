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

Bodies are templates (`{{agent.display_name}}`, `{{agent.id}}`, `{{project.name}}`). `presets/` holds kernel plugin bundles (P12-16): `developer`, `reviewer`, `qa`, `verifier`. A profile picks one with `preset:`; each row names a kernel plugin (`sandbox`, `shell`, `pty`, `lsp`, `edit-strategies`) and may be `disabled: true`. `sandbox` and `shell` are required.
