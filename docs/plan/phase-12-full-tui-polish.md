# P12 — Full TUI, telemetry, kernel refactor → **M9 (part)**

**TA:** §25.4, §8.5 (registry last), §8.10 step 9 · **DESIGN:** all of §5, §6.9–6.10, §6.20–6.21, §7, §11, §12, §13
**Exit:** every DESIGN acceptance criterion (§13) is checked off against a recorded fixture. The kernel registry is in place and all CI is green.

| ID | Task | Owner |
|---|---|---|
| P12-01 | `telemetry`: roll-ups per agent/task/sprint/profile/provider/phase; trace tree; optional OpenTelemetry export | B |
| P12-02 | API `/costs` + CSV export; `/budget set` | B |
| P12-03 | TUI `Sparkline` + screen 20 **Costs & telemetry** | B |
| P12-04 | TUI `Palette` + screen 21 **Command palette** (fuzzy commands/agents/tasks/checkpoints/docs, Tab completion, recents) | B |
| P12-05 | Every `/command` from DESIGN §5.2 wired in `commands.ts` and the CLI (each TUI action is also a CLI command) | B |
| P12-06 | Messaging `:id` steering / `:id+` follow-up; user messages stored in the session | B |
| P12-07 | Agent detail finished: mode badge history, shell timer + collapse, private memory inspector, `k` kill/restart with in-flight confirmation | B |
| P12-08 | Diff viewer finished: split view, hunk nav, full file, blame (agent + task per line), filters u/c/m/r, a/t grouping | B |
| P12-09 | Responsive layout (§11 width/height breakpoints, too-small screen) | B |
| P12-10 | Themes: dark, light, high-contrast, `NO_COLOR`; `--ascii`; `--reduced-motion`; 30 fps throttle + burst coalescing | B |
| P12-11 | `agileforge tail --plain`; OSC 52 copy `y`; `~/.agileforge/keys.json` overrides | B |
| P12-12 | Empty / loading / offline / crashed states on every screen (§7.5) | B |
| P12-13 | Reducer fixture test per screen | B |
| P12-14 | `vendor(deepseek-harness)`: copy registry + capability files | A |
| P12-15 | `kernel/registry.ts`: move providers, tools, sandboxes, edit strategies, graph engine and TUI adapter into registered plugins; swapping the sandbox moves shell/PTY/LSP with it. No behaviour change (all tests green) | A |
| P12-16 | `profiles/presets/` (developer, reviewer, QA, verifier) | A |
| P12-17 | `pi-tui` fallback adapter, only if the P3 spike found OpenTUI unreliable on any target terminal | B |
