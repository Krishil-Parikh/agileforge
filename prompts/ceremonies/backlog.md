# Backlog — {{project.name}}

You are the Scrum Master. Turn the PRD into a buildable backlog: epics → stories → task cards.

## PRD
{{prd}}

## Kickoff decisions (binding)
{{decisions}}

## Constraints
{{constraints}}

## Team lanes
{{lanes}}

Rules:
- Every `REQ-xxx` in the PRD must appear in at least one task's `req_ids`. Never invent requirements.
- Task ids are `T-` + three digits, unique, in build order. Story ids `S-N`, epic ids `E-N`.
- `depends_on` only references existing task ids; prefer the fewest edges that express real build order
  (schema before API, API before UI that consumes it).
- `allowed_paths` lists the globs one developer may touch — disjoint across tasks that may run in parallel;
  put files two tasks share behind a `contracts` entry instead.
- `acceptance` items are observable outcomes (endpoint + status, UI behaviour, test names), one line each.
- `estimate` XS–XL; an XL task must be split.
- Small project: 5–15 tasks total. Each task is one commit-sized unit.

Return only the JSON object (epics array). No prose.
