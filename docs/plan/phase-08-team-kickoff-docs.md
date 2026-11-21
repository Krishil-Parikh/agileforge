# P8 — Team forming, kickoff debate, three documents → **M5**

**TA:** §10, §14, §15 · **DESIGN:** screens 05, 06, 07, §8.1
**Exit (M5):** a problem statement goes through the debate to PRD/TA/DESIGN with valid Mermaid. The consistency check passes. The approve / request-changes / edit-myself loop works and creates the `sme_docs_approved` checkpoint.

| ID | Task | Owner |
|---|---|---|
| P8-01 | `vendor(pi)`: copy skills loader + AGENTS.md loader → `agents/skills.ts`, `agents/instructions.ts` | B |
| P8-02 | `skills/` starter set (13 SKILL.md folders from TA §10.3) + `.agileforge/skills.lock` with SHAs | B |
| P8-03 | Tool `skill_load(name)` (progressive disclosure); middleware slot 3 "skills index" | A |
| P8-04 | `prompts/`: identity, role bodies, the 7 mode fragments, ceremony templates; plan mode (deepseek-harness pattern) | B |
| P8-05 | `agents/compose.ts`: cache-stable prefix + volatile suffix (TA §10.4); `agent.mode_changed` without a new session | B |
| P8-06 | `profiles/`: scrum-master, architect, judge, qa, verifier, advisor (developer already exists) | B |
| P8-07 | `orchestrator`: complexity score (§14.1 weighted signals; layers/integrations via `utility` structured output) | A |
| P8-08 | Roster rules (§14.2) + lane/skill assignment (§14.3); coupling lowers parallelism | A |
| P8-09 | `agile/meeting.ts`: generic meeting engine on A2A `contextId`; `meeting.*` events; turns stream | B |
| P8-10 | `agile/debate.ts`: round 0 brief, round 1 independent proposals (no peeking), clustering into ≤7 questions, ≤3 critique rounds, evidence citations required | B |
| P8-11 | Judge step (Gemini `judge`, debaters on Ollama), per-question decision + confidence + dissent; `debate_deadlock` approval | B |
| P8-12 | `decisions/` ADR writer + checkpoint `post_kickoff_debate` | B |
| P8-13 | `docs/generate.ts`: PRD → TA → DESIGN in sequence with the required sections (§15.2) | B |
| P8-14 | `docs/mermaid.ts`: extract and parse blocks (mermaid parser / `mmdc` if present), ≤2 author retries | B |
| P8-15 | `docs/consistency.ts`: REQ coverage, ER ↔ DDL, API ↔ TA; fix loop | B |
| P8-16 | `docs/versions.ts`: versions, diffs, comments per section, change requests; approved docs read-only in `.team-memory/docs/` | B |
| P8-17 | API `/documents/:kind`, `/documents/:kind/review`; `$EDITOR` re-ingest + re-check | A |
| P8-18 | Phase runners: TeamForming, Kickoff, DocsDraft, SMEReview | A |
| P8-19 | TUI screen 05 **Team roster** (score bars, coupling note, +/−/e/m, approve) | B |
| P8-20 | TUI screen 06 **Meeting room** (rounds, stance tags, evidence links, agenda, interject, ask judge, decide deadlock) | B |
| P8-21 | TUI screen 07 **Document studio** (tabs, REQ highlight, inline comments, Mermaid ticks + preview via Kitty/iTerm/Sixel or system viewer, version compare, approve) | B |
| P8-22 | M5 demo (fake-provider recorded run in CI + one live Ollama/Gemini run) + tag `m5` | A |
