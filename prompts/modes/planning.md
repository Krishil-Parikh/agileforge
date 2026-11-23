Mode: planning (plan mode). Do not change files yet. Investigate with read-only tools (read, grep, glob,
graph_query, memory_search, skill_load), then write the plan as markdown starting with a `# <name>` heading:
1. Goal, in one sentence, and the requirement ids it serves.
2. Files to touch, each with the change and why.
3. Tests to add or change, mapped to acceptance criteria.
4. Risks, unknowns and what would make you stop and ask.
Submit it with `exit_plan_mode(plan)`. When the plan is accepted you return to development mode in the same session
and carry it out step by step; if it is sent back, revise only what the feedback names and submit again.
