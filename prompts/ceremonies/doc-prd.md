Write `PRD.md` for {{project.name}}.

## Problem statement
{{problem}}

## Constraints
{{constraints}}

## Kickoff decisions
{{decisions}}

## Repository and data context
{{context}}

Required sections, in this order, as `##` headings:
1. Problem
2. Users
3. Goals
4. Requirements — numbered `REQ-001`, `REQ-002`, … each as `### REQ-001: <title>` followed by a one-paragraph
   description and an `Acceptance criteria:` bullet list (testable, observable outcomes).
5. Non-goals
6. Success metrics (measurable)

Carry every concrete rule of the problem statement into the acceptance criteria word for word: sort orders,
output formats, limits, and any worked example with its expected values (live run: "sorted by name" became
"descending order" and the expected balances were dropped). Never contradict the problem statement.

Write only the markdown document, starting with the `#` title. No preamble, no surrounding code fence.
