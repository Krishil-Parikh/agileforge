Sprint {{sprint}} · standup {{number}}. Answer for your role ({{agent.role}}) — three short fields, nothing else.

## Merged since the last standup
{{merged}}

## Your last standup
{{last}}

Rules:
- `done`: what you shipped since the last standup (task ids or one-line facts).
- `doing`: what you are on right now, one entry.
- `blockers`: anything waiting on a person, another agent, or a decision — empty list if none.
- If nothing changed since your last standup, set `no_update: true` and leave the lists empty. Do not invent filler.
