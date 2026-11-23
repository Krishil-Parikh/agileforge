---
name: docs-mermaid
description: "Write valid Mermaid diagrams (ER, flowchart, sequence, state) for PRD/TA/DESIGN documents."
stack_tags: [mermaid, docs, documentation, diagrams, markdown]
required_tools: [read, write, edit]
---

# docs-mermaid

## When to use
A document needs an ER diagram, flowchart, sequence or state diagram. Every diagram is parsed before review; a broken diagram is sent back to you with the parser error.

## Rules
1. Fence every diagram as a mermaid code block; one diagram per block, first line is the type (`erDiagram`, `flowchart TD`, `sequenceDiagram`, `stateDiagram-v2`).
2. Node ids are plain identifiers (`userSvc`); put human text in labels: `userSvc["User service"]`. Quote any label with spaces, punctuation or parentheses.
3. ER diagrams: entity names match DDL table names exactly; attributes as `type name PK|FK`; relationships like `users ||--o{ orders : places`.
4. Sequence diagrams: declare `participant` aliases first; use `->>` for calls and `-->>` for replies; `alt/else/end`, `loop/end`, `par/and/end` must be closed.
5. Avoid characters Mermaid treats specially in unquoted labels: `()[]{}<>;:#`. Use `<br/>` for line breaks inside quoted labels.
6. Keep diagrams small (at most 25 nodes); split big ones.
7. Every table in the ER diagram must exist in the TECHNICAL_APPROACH DDL, and every screen/API named in a flow must exist in the docs.

## Common mistakes
- `end` used as a node id (reserved word): rename it.
- Unbalanced `subgraph`/`end`.
