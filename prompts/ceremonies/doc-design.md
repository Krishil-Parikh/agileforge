Write `DESIGN.md` for {{project.name}}. It must be consistent with the PRD and the TECHNICAL_APPROACH below.

## PRD
{{prd}}

## TECHNICAL_APPROACH
{{ta}}

## Repository and SME context (page layout and flows here are binding for Screens)
{{context}}

Required sections, in this order, as `##` headings:
1. ER diagram — one ```mermaid erDiagram whose entities are exactly the tables in the TA DDL
2. Flows — ```mermaid flowcharts for the main user flows
3. Sequences — ```mermaid sequenceDiagrams for the main API interactions (only APIs defined in the TA)
4. Screens — one `###` per screen with its states (empty, loading, error, populated)
5. Requirement mapping — a table `| REQ | Screen |` with a row for every REQ id in the PRD

Write only the markdown document. No preamble.
