Write `TECHNICAL_APPROACH.md` for {{project.name}}. It must be consistent with the PRD below and the kickoff
decisions.

## PRD
{{prd}}

## Kickoff decisions
{{decisions}}

## Repository context
{{context}}

Required sections, in this order, as `##` headings:
1. Architecture (with one ```mermaid flowchart of the components)
2. Components (one `###` per component: responsibility, technology, owner lane)
3. Database schema — the full DDL in one ```sql block (`CREATE TABLE` for every table)
4. APIs — an OpenAPI 3 excerpt in a ```yaml block listing every endpoint (`paths:`)
5. Data flows (at least one ```mermaid sequenceDiagram)
6. Infrastructure
7. Risks
8. Requirement mapping — a table `| REQ | Component |` with a row for every REQ id in the PRD

Write only the markdown document. No preamble.
