# ceremonies

Templates for structured meetings and document generation (TA §15). Rendered with `{{var}}` placeholders by
`@agileforge/agile` / `@agileforge/docs`; unknown placeholders stay visible so a missing variable is obvious.

| File | Used by |
|---|---|
| `kickoff-brief.md` | Round 0 brief sent to every debater |
| `kickoff-proposal.md` | Round 1 independent proposal (no other proposals visible) |
| `kickoff-cluster.md` | Chair clusters proposals into ≤ 7 open questions |
| `kickoff-critique.md` | Rounds 2–3: position on one question, with evidence |
| `kickoff-judge.md` | Judge decision per question + confidence + dissent |
| `backlog.md` | Scrum Master: PRD → epics → stories → task cards (P9) |
| `standup.md` | Sprint standups: done/doing/blockers per agent (P9) |
| `review.md` | Sprint review verdicts (accept/extend) on demo results (P9) |
| `retro.md` | Retrospective: well/badly/agreements fed into prompts (P9) |
| `doc-prd.md`, `doc-ta.md`, `doc-design.md` | Document authors (§15.2) |
| `doc-revise.md` | Revise only commented sections (§15.3) |
| `doc-mermaid-fix.md` | Fix a diagram the parser rejected |
| `doc-consistency.md` | Fix consistency findings across the three docs |
