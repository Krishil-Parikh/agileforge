# P10 — Parallel developers, contracts, leases, full A2A → **M7**

**TA:** §16.3–16.5, §18 (all), §8.3 LSP + conflicts, §8.6 human slot
**Exit (M7):** 2 developers work in parallel on FE/BE with an agreed contract. No files are clobbered (property tests plus a live run). Conflicts are resolved through the queue in integration mode.

| ID | Task | Owner |
|---|---|---|
| P10-01 | `scheduler/leases.ts`: exclusive globs + line ranges, expiry 30 min renewed on activity, lease requests to holder | A |
| P10-02 | `beforeTool` lease check for edit/write; sandbox writable paths = leased globs | A |
| P10-03 | Property tests: random DAGs + leases never overlap running tasks (fast-check) | A |
| P10-04 | `contracts/ledger.ts`: proposed → agreed → fulfilled → verified / broken → integration task | A |
| P10-05 | Contract checkers: `api_contract` (OpenAPI request/response test), `db_schema` (temp DB + information_schema), `type_def` (compile consumer), `event_schema` (JSON Schema), `file_scope` (leases) | A |
| P10-06 | Tools `contract_propose`, `contract_accept`, `contract_check`; negotiation ≤3 rounds, architect decides; contract sync ceremony → `contracts/<name>.md` | A |
| P10-07 | Scheduler parallel gate (§16.3 flow) + max-parallel from roster + a reserved human slot | A |
| P10-08 | `a2a/router.ts`: all traffic through the daemon, recorded in `a2a_tasks`, who-may-talk matrix (§18.4), pause-aware delivery, 20 msgs/task limit, >2k-token messages → artifact | A |
| P10-09 | A2A ops mapping (§18.2): agent cards at `/.well-known/agent-card.json`, INPUT_REQUIRED/AUTH_REQUIRED → approvals, `referenceTaskIds`, `SubscribeToTask` on reconnect | A |
| P10-10 | `TeamMessage` envelope + heads-up broadcasts + "integrated moved" notices + pre-merge rebase | A |
| P10-11 | `vendor(oh-my-pi)`: copy LSP + conflict helper files | A |
| P10-12 | `tools/lsp/`: diagnostics, definition, references, rename-with-imports; "zero new diagnostics before commit"; `no_lsp:<lang>` fallback | A |
| P10-13 | `gitops/conflicts.ts` + integration mode flow | A |
| P10-14 | TUI: parallel lanes in Mission Control DAG with contract edges; Agent detail inspector leases + contracts | B |
| P10-15 | M7 golden run (FastAPI + React CRUD, 2 devs) + tag `m7` | A |
