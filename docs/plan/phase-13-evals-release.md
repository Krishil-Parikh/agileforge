# P13 — Evals, hardening, release → **M9 exit / v1.0.0**

**TA:** §27, §29 · **DESIGN:** §12 terminals, §13
**Exit (M9 / v1.0.0):** the golden-project evals run nightly, metrics are tracked, CI passes on all three OSes, and the docs are complete.

| ID | Task | Owner |
|---|---|---|
| P13-01 | `evals/` harness: run a golden project headless with a budget, then score it | B |
| P13-02 | Golden S: CLI todo (greenfield) + hidden test suite | B |
| P13-03 | Golden M: FastAPI + React CRUD with auth | B |
| P13-04 | Golden M: add a feature to a pinned open-source repo (existing tests must not break; diff size) | B |
| P13-05 | Golden L: data pipeline + dashboard from CSV, with a hidden requirements checklist vs the verifier | B |
| P13-06 | Metrics: pass rate, $/project, minutes, parallel-conflict rate, verifier false-positive rate, human interventions → `evals/results/*.json` + a trend report | B |
| P13-07 | Nightly GitHub Actions eval workflow (Ollama service container + Gemini secret) | A |
| P13-08 | CI matrix ubuntu/macos/windows; terminal smoke tests (Windows Terminal, tmux, SSH) | A |
| P13-09 | Hardening pass from TA §29 risks: each risk gets a test or eval check | A |
| P13-10 | Security review: redaction coverage, sandbox escapes, 0600 files, 127.0.0.1 bind, prompt injection via repo content | A |
| P13-11 | User docs: install, quickstart, configuration (`llm.yaml`, `project.yaml`), troubleshooting, per-package READMEs complete | B |
| P13-12 | Final PROVENANCE / THIRD_PARTY_NOTICES audit against `vendor/` and `upstream.lock.json` | A |
| P13-13 | Regenerate the DESIGN mockups and compare them with the real screens; fix any differences | B |
| P13-14 | Changelog, tag `m9` + `v1.0.0`, GitHub release (private) | A |
