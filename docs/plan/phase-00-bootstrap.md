# P0 — Bootstrap: repo, accounts, skeleton, vendoring

**Goal:** a private, CI-guarded Bun monorepo matching TA §6. Both accounts can commit to it, and every upstream harness is cloned and pinned.

**Exit:** `bun install && bun run check` passes in CI (lint, typecheck, depcruise, tests). Both accounts have pushed at least one commit. `vendor/upstream.lock.json` pins 7 repos.

## Tasks

| ID | Task | Owner | Commit |
|---|---|---|---|
| P0-01 | `gh repo create Krishil-Parikh/agileforge --private`, `git init` in `C:\Users\krish\Downloads\agileforge`, add README stub | A | `chore: initial commit` |
| P0-02 | `gh api -X PUT repos/Krishil-Parikh/agileforge/collaborators/krishamaisheri -f permission=push`, then accept as B: `gh api user/repository_invitations` → `PATCH …/<id>` | A→B | (no commit) |
| P0-03 | `scripts/commit-as.sh` (see commit-protocol.md) plus `.gitattributes` (LF) | A | `chore: add two-account commit helper` |
| P0-04 | Copy `technical_approach.md`, `design.md`, `images/`, `tools/render_tui.py` and this `plan/` into `docs/` | B | `docs: add technical approach, design and build plan` |
| P0-05 | Root `package.json` (bun workspaces `apps/*`, `packages/*`), `tsconfig.base.json` (strict, path aliases `@agileforge/*`), `biome.json` | A | `chore: bun workspace, tsconfig, biome` |
| P0-06 | Scaffold all 24 packages and 4 apps with the §6.2 skeleton (README, package.json, `src/index.ts`, `src/types.ts`, `test/`) | A (packages) / B (apps + tui) | 2 commits |
| P0-07 | Empty folders with READMEs: `profiles/`, `skills/`, `prompts/`, `migrations/`, `evals/`, `vendor/` | B | `chore: add content folders` |
| P0-08 | `.dependency-cruiser.cjs` with the TA §6.4 rules, the SDK list updated to `@google/genai` and `ollama`, plus the full §6.3 allowed-edges matrix as `allowed` rules | A | `ci: module boundary rules` |
| P0-09 | GitHub Actions `ci.yml`: bun install, biome, `tsc -b`, depcruise, `bun test`; matrix ubuntu + windows (macOS added in P13) | A | `ci: lint/typecheck/boundaries/tests` |
| P0-10 | Repo `CLAUDE.md` + `AGENTS.md`: module rules, one-LLM-folder rule, commit protocol, "ChainScope CLAUDE.md does not apply" | B | `docs: agent instructions for this repo` |
| P0-11 | `.gitignore` (`.upstream/`, `node_modules`, `.agileforge/worktrees`), `THIRD_PARTY_NOTICES.md`, `vendor/PROVENANCE.md` header | A | `chore: notices and provenance ledger` |
| P0-12 | `scripts/vendor-sync.ts`: clone the 7 repos into `.upstream/`, write and verify `vendor/upstream.lock.json` (SHAs) | A | `chore: vendor-sync script + lock` |
| P0-13 | Copy each upstream `LICENSE` (+ NOTICE) into `vendor/<name>/`, one commit per source, by the owner from vendor-map | A/B | 7 small `vendor(...)` commits |
| P0-14 | `scripts/dev-prereqs.ps1` + `.sh`: check that `ollama serve` is reachable, pick a coding model by RAM and `ollama pull` it, check `GEMINI_API_KEY`. Report which embedder tier will be active (Ollama embed / Gemini / local ONNX / none). Never fail because an embedding model is missing | B | `chore: dev prerequisites script` |
| P0-15 | Tag `p0` | A | — |
