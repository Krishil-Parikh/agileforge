# P11 — Verifier, RTM, advisor, supervisor → **M8**

**TA:** §19, §20, §8.3 advisor + subagents, §8.8 sanitize · **DESIGN:** screens 14 (RTM/verifier), 19, §8.2
**Exit (M8):** the verifier produces a report against the PRD using only evidence that ran. The advisor is consulted on a stuck bug. The supervisor catches an injected loop.

| ID | Task | Owner |
|---|---|---|
| P11-01 | `qa/rtm.ts`: REQ → tasks → commits (from trailers) → tests → last result; rebuildable from git alone | B |
| P11-02 | `qa/verifier.ts`: flow from TA §19.2: probe tests for missing coverage, judge checks coverage strength, MET / NOT MET, gaps → backlog | B |
| P11-03 | Phase runner Verifying (+ optional run at sprint review) + checkpoints `pre_verification`, `completed` + `merge_to_main` approval | A |
| P11-04 | `vendor(oh-my-pi)`: copy advisor files → `agents/advisor/` (advise-only, no write tools) | A |
| P11-05 | Advisor: `AdvisorAdvice` structured output, topic mode fragments (debugging/architecture/security/performance), scoped evidence pack, budget + "no repeat without new evidence", `advisor_calls` | A |
| P11-06 | Tool `ask_advisor`; tool `request_human` (`custom_guidance`) | A |
| P11-07 | `harness/subagent.ts`: short-lived isolated researcher (pattern) | A |
| P11-08 | `middleware/sanitize.ts`: tag untrusted repo/web/subagent text; injected-instruction scan | A |
| P11-09 | Supervisor detectors: loop, stall, token burn, chatter, scope creep, drift (graph distance), each with its action ladder | A |
| P11-10 | Utility-worker helper (spawned for judgement calls: failure classification, summaries) | A |
| P11-11 | TUI screen 14 RTM + verifier part | B |
| P11-12 | TUI screen 19 **Advisor & supervisor** (consultations, evidence view, detectors, budget, consult now) | B |
| P11-13 | M8 demo + tag `m8` | A |
