# AgileForge — Design

> How the terminal UI looks, behaves and connects to the daemon. Every screen has a rendered mockup in [`images/tui/`](./images/tui/).

| | |
|---|---|
| **Document** | Design (v1.0) |
| **Companion** | [`technical_approach.md`](./technical_approach.md) |
| **TUI framework** | OpenTUI (`@opentui/core` + `@opentui/solid`), the renderer used by OpenCode. Fallback: Pi's `pi-tui` |
| **Min terminal** | 120 × 36 (full layout from 160 × 46) |
| **Input** | Keyboard-first; mouse optional (click to focus, scroll) |
| **Mockups** | 21 PNGs rendered from `tools/render_tui.py` |

---

## Table of contents

1. [Design goals](#1-design-goals)
2. [Screen map](#2-screen-map)
3. [Global layout](#3-global-layout)
4. [Visual language](#4-visual-language)
5. [Navigation and keys](#5-navigation-and-keys)
6. [Screens](#6-screens)
7. [Interaction patterns](#7-interaction-patterns)
8. [Key user flows](#8-key-user-flows)
9. [Data flow: daemon → TUI](#9-data-flow-daemon--tui)
10. [TUI code structure](#10-tui-code-structure)
11. [Responsive behaviour](#11-responsive-behaviour)
12. [Accessibility and terminal compatibility](#12-accessibility-and-terminal-compatibility)
13. [Design acceptance criteria](#13-design-acceptance-criteria)
14. [Regenerating the mockups](#14-regenerating-the-mockups)

---

## 1. Design goals

| Goal | What it means on screen |
|---|---|
| **See everything** | Every agent's mode, task, current tool call, live diff, cost and context use is one keypress away |
| **Interrupt rarely, clearly** | The UI is quiet by default. Things that need you go to a single **Approvals** queue with a red ⚑ count in the header |
| **Control at every level** | Pause the project, pause one agent, message one agent, retry a task, restart from any checkpoint |
| **Nothing lives only in the UI** | The TUI is a client. Close it any time; the daemon keeps working. Reopen and it catches up |
| **Readable at a glance** | Consistent colours per agent, one status badge style, the same layout skeleton on every screen |
| **Text first** | Diagrams are drawn with box characters. Mermaid in documents gets a rendered preview option |

---

## 2. Screen map

```mermaid
flowchart TD
    L["01 Launcher"] --> W["02 New project wizard"]
    L --> MC["08 Mission control"]
    L --> TL["17 Timeline"]
    W --> PF["03 Environment preflight"]
    PF --> IN["04 Ingestion"]
    IN --> TR["05 Team roster"]
    TR --> MR["06 Meeting room"]
    MR --> DS["07 Document studio"]
    DS --> SB["11 Sprint board"]
    SB --> MC

    MC --> AD["09 Agent detail"]
    MC --> SB
    MC --> AP["18 Approvals"]
    AD --> DV["10 Diff viewer"]
    AD --> ADV["19 Advisor & supervisor"]
    SB --> AD
    MC --> MT["12 Standup / meetings"]
    MC --> GI["13 Git & integration"]
    GI --> QA["14 QA & verification"]
    MC --> ME["15 Memory explorer"]
    ME --> KG["16 Knowledge graph"]
    MC --> TL
    MC --> CO["20 Costs & telemetry"]
    MC --> ENV["03 Environment"]

    CP["21 Command palette (Ctrl+P)"] -.-> MC
    CP -.-> TL
    CP -.-> AD
```

Setup screens (02–07) run once per project, in order. After the SME approves the docs, **Mission Control** is home, and every other screen is one key away.

---

## 3. Global layout

Every project screen shares one skeleton:

```text
┌ header ─────────────────────────────────────────────────────────────────────────────────────────┐
│ ◆ AgileForge  project │ screen │ sprint · day │ STATE │ agents │ $spent/$budget │ ⚑ approvals   │
├ nav ───────┬ main ─────────────────────────────────────────────────┬ inspector ─────────────────┤
│ 1 Mission  │                                                      │ details of whatever is     │
│ 2 Agents   │   the selected screen                                │ selected in main           │
│ 3 Meetings │                                                      │                            │
│ …          │                                                      │                            │
│ AGENTS     │                                                      │                            │
│ ● sm       │                                                      │                            │
│ ● dev-fe   │                                                      │                            │
├ live events ───────────────────────────────────────────────────────────────────────────────────┤
│ 10:42:07 dev-be-01   edit api/src/orders/routes.ts +38 −4                                       │
│ 10:42:11 qa-01       run_tests candidate-0042 · 112 passed · 1 failed                           │
├ command bar ───────────────────────────────────────────────────────────────────────────────────┤
│ › type / for commands, : to message an agent        ^P palette  space pause  ? help  q quit     │
└─────────────────────────────────────────────────────────────────────────────────────────────────┘
```

| Region | Size | Content |
|---|---|---|
| Header | 1 row | Project, current screen, sprint/day, project state badge, agent count, spend vs budget, approvals count (red when > 0) |
| Nav | 22 cols | Screens with hotkeys, then the agent list with live status dots |
| Main | flexible | The current screen |
| Inspector | 44 cols (hidden < 140 cols) | Details for the selected row, card or node |
| Live events | 5 rows (expand with `E`) | Last events, colour-coded by agent; filterable |
| Command bar | 1 row | Input for `/commands` and `:messages`, plus context key hints |

![Mission control showing the global layout](./images/tui/08-mission-control.png)

---

## 4. Visual language

### 4.1 Palette

The default theme is dark, close to Tokyo Night. All colours are theme tokens, never hard-coded in components.

| Token | Hex | Used for |
|---|---|---|
| `bg` | `#1a1b26` | Background |
| `fg` | `#c0caf5` | Normal text |
| `muted` | `#565f89` | Labels, timestamps, hints |
| `border` | `#3b4261` | Panel borders, inactive key caps |
| `accent` | `#7aa2f7` | Focus, selection, titles, links |
| `ok` | `#9ece6a` | Passed, merged, healthy, `+` diff lines |
| `warn` | `#e0af68` | Spend, warnings, paused |
| `danger` | `#f7768e` | Failed, blocked, approvals, `−` diff lines |
| `info` | `#7dcfff` | IDs (tasks, SHAs, REQs), tool names |
| `special` | `#bb9af7` | Meetings, decisions, hunk headers |

### 4.2 Agent colours

Each agent keeps one colour everywhere: nav dot, event stream, board cards, diff attribution.

| Role | Colour |
|---|---|
| Scrum Master | purple `#bb9af7` |
| Architect / Judge | cyan `#7dcfff` |
| Frontend dev | green `#9ece6a` |
| Backend dev | yellow `#e0af68` |
| Data / DevOps dev | cyan / teal |
| QA | orange `#ff9e64` |
| Verifier | pink `#ff007c` |
| Advisor | teal `#2ac3de` |
| System (daemon, env, supervisor) | muted |
| You | white |

### 4.3 Status language

| Kind | Glyphs / badges |
|---|---|
| Agent status | `●` working · `◐` waiting / running · `○` idle · `⊘` blocked · `✕` error |
| Task stage | `✓` done · `◐` working · `·` queued · `⊘` blocked |
| Project state badge | `RUNNING` (green) · `PAUSED` (yellow) · `RECOVERY` (red) · `SME REVIEW` (yellow) · `KICKOFF` (purple) · `DONE` (blue) |
| Attention | `⚑` red flag, always with a count |
| Diffs | `+` green, `−` red, `@@` purple, line numbers muted |

**Never use colour alone.** Every coloured state also has a glyph or a word (§12).

### 4.4 Density rules

- One idea per panel. Panel titles say what the panel is ("Team", "Merge queue"), not decoration.
- Tables over prose. Prose only for agent messages and documents.
- Long text truncates with `…` and expands in the inspector.
- Numbers use the same units everywhere: `$0.00`, `12k` tokens, `4m 12s`.

---

## 5. Navigation and keys

### 5.1 Global keys

| Key | Action |
|---|---|
| `1`–`9`, `0` | Mission Control, Agents, Meetings, Sprint Board, Documents, Diffs, Git, QA, Memory, Graph |
| `t` `a` `e` `v` `$` | Timeline, Approvals, Environment, Advisor, Costs |
| `Ctrl+P` | Command palette |
| `/` | Command mode in the command bar |
| `:` | Message mode: `:dev-be-01 check enum casing` sends a steering message |
| `Space` | Pause / resume the whole project (asks for confirmation) |
| `Tab` / `Shift+Tab` | Move focus between main and inspector |
| `↑↓` or `j/k` | Move selection |
| `Enter` | Open selected item |
| `Esc` | Back / close overlay |
| `E` | Expand or collapse the event stream |
| `f` | Filter (context-dependent) |
| `?` | Help overlay for the current screen |
| `q` | Quit the TUI (the daemon keeps running) |

Keys are configurable in `~/.agileforge/keys.json`. Single-letter keys never fire while a text input has focus.

### 5.2 Commands

```text
/new                      /open <project>          /pause            /resume
/checkpoint "<label>"     /restart <checkpoint>    /timeline
/agent message <id> "…"   /agent pause <id>        /agent resume <id>   /agent restart <id>
/agent mode <id> <mode>   /retry <task>            /reassign <task> <agent>   /cancel <task>
/task new                 /sprint plan             /sprint review    /standup now
/qa run                   /verify                  /advisor <topic>
/approve <id>             /reject <id>             /env check        /env install <tool>
/docs open <prd|ta|design>   /docs approve         /memory search "<q>"   /graph find "<symbol>"
/budget set <scope> <usd> /costs                   /help
```

---

## 6. Screens

Each screen below lists its purpose, what it shows, what you can do, and which events keep it live.

### 6.1 Launcher

![Launcher](./images/tui/01-launcher.png)

**Purpose:** The entry point when you run `agileforge`. It starts the daemon if it isn't running.

| Shows | Actions |
|---|---|
| Daemon status and address | `n` new project · `o` open · `r` resume · `t` restart from checkpoint · `d` doctor · `s` settings |
| All projects: phase, status badge, last activity, spend | `↑↓` select, `Enter` open |
| **Attention** box for projects needing recovery after a crash | `R` resume safely · `T` restart from checkpoint · `I` inspect what happened |

**States:** If there are no projects yet, the screen shows a large "Create your first project" prompt. If the daemon is unreachable, it shows a start-daemon option and the log path.

---

### 6.2 New project wizard

![New project wizard](./images/tui/02-new-project-wizard.png)

**Purpose:** Collect everything an SME would give a developer.

Steps: **Problem → Code source → Documents → Datasets → Constraints & budget → Review & create.**

| Step | Inputs | Notes |
|---|---|---|
| Problem | Multi-line text or `.md` file | `Ctrl+E` opens `$EDITOR` for long briefs |
| Code source | Greenfield / GitHub URL / local folder; isolated vs in-place | URL is checked live (reachable, file count, default branch) |
| Documents | Files or folders (PDF, MD, DOCX, images, SQL, OpenAPI) | `Ctrl+O` file picker; drag-drop if the terminal supports it |
| Datasets | CSV, Parquet, JSON, Excel, SQLite | Size shown; very large files are profiled on a sample first |
| Constraints & budget | Stack preferences, forbidden areas, $ budget, max developers | Defaults from `~/.agileforge/llm.yaml` |
| Review & create | Summary of everything | `Enter` creates the project and starts preflight |

The right panel previews what's detected (languages, frameworks, tests, CI, DB) and what's attached.

---

### 6.3 Environment preflight

![Environment preflight](./images/tui/03-environment-preflight.png)

**Purpose:** Find out what your machine has, and fix or route around what's missing before agents start.

| Shows | Actions |
|---|---|
| Table: check, what's needed, what was found, status badge | `i` install (shows the exact command first) |
| Summary (OK / missing / optional) | `s` skip → creates a degraded mode (e.g. `no_docker`) |
| **Approval card** for the selected missing item: which tasks need it, the install command, what it changes, whether it's reversible, what happens if you skip | `m` "I'll install it myself" → `r` re-check |
| | `c` custom instruction to the DevOps agent |

Install output streams into a terminal pane inside this screen, so you see exactly what runs.

---

### 6.4 Ingestion

![Ingestion](./images/tui/04-ingestion.png)

**Purpose:** Show the system understanding your code, docs and data.

| Shows | Notes |
|---|---|
| Pipeline progress bars: clone, Graphify code pass, Graphify docs pass, DuckDB profiling, chunk + index, vault | Each step shows counts (nodes, edges, rows, chunks) |
| Code graph summary: most-connected nodes, communities | `g` opens the full Graph screen |
| Dataset profile: columns, types, null %, value distribution | `d` opens all dataset profiles |

---

### 6.5 Team roster

![Team roster](./images/tui/05-team-roster.png)

**Purpose:** Show why the team has the size it has, and let you change it.

| Shows | Actions |
|---|---|
| Complexity score with each weighted signal as a bar | — |
| A note when coupling lowered parallelism | — |
| Proposed roster: agent, role, lane, skills, model profile | `+` add developer · `−` remove · `e` edit lane/skills · `m` change model profile |
| Profile → model mapping | `Enter` approve roster and start kickoff |

---

### 6.6 Meeting room

![Meeting room](./images/tui/06-meeting-room.png)

**Purpose:** Watch any meeting (kickoff debate, contract sync, standup, review, retro) live, and step in.

| Shows | Actions |
|---|---|
| Transcript grouped by round and question; each turn shows agent, stance tag (`position A`, `amend B`), text and **evidence links** | `↑↓` scroll · `Enter` on evidence opens the file, graph node or artifact |
| Agenda: open questions with ✓ / ▸ / · | `j` ask the judge now |
| Participants and their state | `i` interject as SME (your message goes to all participants, marked as SME) |
| Round counter, tokens, cost | `d` deadlock → decide yourself (pick an option or write one) |

Meeting turns arrive as `meeting.turn` events and stream token by token.

---

### 6.7 Document studio

![Document studio](./images/tui/07-document-studio.png)

**Purpose:** Review, comment on, edit and approve `PRD.md`, `TECHNICAL_APPROACH.md` and `DESIGN.md`.

| Shows | Actions |
|---|---|
| Tabs for the three docs with version and status | `Tab` next doc |
| Rendered markdown with requirement IDs highlighted and your comments inline | `c` comment on the section under the cursor |
| Mermaid blocks with a validity tick | `p` preview: renders the diagram to an image and opens it (Kitty/iTerm2/Sixel inline when supported, otherwise the system viewer) |
| **Review panel:** diff between versions, consistency check results | `v` compare any two versions |
| | `e` edit in `$EDITOR` → on save, the doc is re-validated and re-checked |
| | `r` request changes (sends your comments to the authors) |
| | `a` approve all three → locks versions, creates a checkpoint |

---

### 6.8 Mission control (home)

![Mission control](./images/tui/08-mission-control.png)

**Purpose:** The one screen that tells you how the project is doing right now.

| Area | Content |
|---|---|
| Tiles | Sprint progress · `integrated` SHA and health · spend vs budget · things needing you |
| Team table | Every agent: colour, mode (debugging in red, meetings in purple), task, what it's doing this second, context use, cost |
| Sprint task graph | Box-drawn DAG with stage glyphs and which tasks run in parallel (and through which contract) |
| Inspector | Attention items, supervisor notes, merge queue, next ceremony |

`Enter` on an agent opens Agent Detail. `Enter` on a task opens the task in Sprint Board.

---

### 6.9 Agent detail

![Agent detail](./images/tui/09-agent-detail.png)

**Purpose:** Watch one agent think and work, in real time.

| Area | Content |
|---|---|
| Header | Agent, role, lane, **mode badge** (and previous mode), task, worktree path, model |
| Stream | Assistant text as it streams; each tool call as a row with name, arguments summary, lease check, result and timing |
| **Live diff** | Every `edit`/`write` shows a unified diff (`---`/`+++`/`@@`, red/green) inline as it happens |
| Shell output | Streams with a running timer; long output collapses to the last 20 lines |
| Inspector | Session (turns, context %, tokens, cost), leases with expiry, contracts, **private memory** (shown to you, never to other agents), mode history |

Actions: `:` message the agent · `p` pause this agent · `v` ask the advisor for it · `d` open the full diff · `k` kill and restart the worker from its last cursor.

---

### 6.10 Diff viewer

![Diff viewer](./images/tui/10-diff-viewer.png)

**Purpose:** All code changes in one place, across agents.

| Shows | Actions |
|---|---|
| Changed files grouped by **uncommitted (in worktrees)** and **merged today**, with agent colour and `+/−` counts | `u/c/m/r` filter uncommitted / committed / merged / reverted |
| Unified diff with line numbers and syntax colouring | `s` split (side-by-side) view · `j/k` next/prev hunk · `f` full file · `b` blame (agent + task per line) |
| Inspector: attribution (agent, task, REQs, tool call id), lease ownership, contract check result | `a` by agent · `t` by task |

The diff comes from the tool result's `details.unifiedDiff` (live) or from `git diff` (committed or merged). It is never reconstructed from model text.

---

### 6.11 Sprint board

![Sprint board](./images/tui/11-sprint-board.png)

**Purpose:** Plan and track the sprint.

| Shows | Actions |
|---|---|
| Sprint goal, capacity, committed, done, last velocity | — |
| Kanban columns: **Blocked · Queued · Working · Merging/QA · Done** | `Enter` open task · `g` switch to DAG view · `l` list view |
| Cards: id, title, agent colour, short status | `r` reassign · `x` cancel · `R` retry with a fresh session · `n` new task |
| Inspector: full task card (stage, lane, REQs, dependencies, contract, allowed paths, estimate, acceptance checklist) | `o` open the assigned agent |

During **sprint planning** the board is editable: drag cards in or out of the sprint with `<`/`>`, then approve the plan.

---

### 6.12 Standup (and other meetings)

![Standup](./images/tui/12-standup.png)

**Purpose:** Read ceremony outputs quickly.

| Shows | Actions |
|---|---|
| Table per agent: done since last, doing next, blockers (blockers in red) | `←/→` previous / next meeting |
| Scrum Master summary and decisions | `Enter` open the saved markdown |
| Inspector: when, duration, cost, trigger, saved path, **checkpoint created** | `t` restart the project from this meeting |

The same screen shows sprint planning, review, retro and grooming with their own columns. Review adds demo results and REQ coverage. Retro has went well / went badly / changes.

---

### 6.13 Git & integration

![Git & integration](./images/tui/13-git-integration.png)

**Purpose:** See the state of code integration.

| Shows | Actions |
|---|---|
| `integrated` branch: SHA, health, last commits with task ids and agents | `l` full log |
| Worktrees: path, branch, base SHA (⚠ when behind integrated), ahead count, dirty files, agent | `d` diff vs integrated · `Enter` open branch |
| Merge queue: candidate, merge-tree result, QA progress | `m` focus the queue |
| Conflicts, rebase hints, checkpoint shadow refs | — |

---

### 6.14 QA & verification

![QA & verification](./images/tui/14-qa-verification.png)

**Purpose:** Prove `integrated` works and track requirements to evidence.

| Shows | Actions |
|---|---|
| QA runs: target candidate, suite, result, time | `Enter` open run · `l` logs · `r` re-run |
| Latest failure: test, assertion, file:line, what happened next (task reopened) | — |
| **Requirements traceability:** REQ → tasks → number of tests → status badge | `v` run the verifier now |
| Inspector: flaky tests, pending oracle-change requests, verifier status | — |

---

### 6.15 Memory explorer

![Memory explorer](./images/tui/15-memory-explorer.png)

**Purpose:** Inspect what the team knows and how it got there.

| Shows | Actions |
|---|---|
| Search across project memory (hybrid: keyword + meaning) with scores | `/` search |
| The selected note with frontmatter: status, provenance, validity dates, links, superseded notes | `Enter` open · `h` history of the note (all versions) |
| Vault tree: **project** memory and each agent's **private** memory (🔒, read-only for you) | `p` promotion queue → approve or reject proposals |
| Linter status, quarantined facts, per-turn retrieval budget | — |

---

### 6.16 Knowledge graph

![Knowledge graph](./images/tui/16-knowledge-graph.png)

**Purpose:** Navigate code and requirements as a graph.

| Shows | Actions |
|---|---|
| A box-drawn neighbourhood around the focused node, with edge labels (`SATISFIED_BY`, `MODIFIES`, `CALLS`, `TESTS`, `IMPLEMENTS`, `USES`) | `hjkl` move · `Enter` expand node |
| Views: **code**, **requirements → code**, **agents → tasks**, **decisions** | `1–4` switch view |
| Node inspector: file and lines, degree, community, whether the edge came from the AST or was inferred, who touched it, blast radius | `p` shortest path · `n` neighbours · `o` open file · `/` find node |

Layout uses a simple layered algorithm (requirements on top, code below) and caps the view at about 20 nodes, so the picture stays readable.

---

### 6.17 Checkpoint timeline

![Checkpoint timeline](./images/tui/17-checkpoint-timeline.png)

**Purpose:** Pick any point in the project's history and restart from it.

| Shows | Actions |
|---|---|
| Vertical timeline of checkpoints: label, kind, time; the selected one highlighted | `↑↓` select |
| Forks listed under the timeline (old timelines stay browsable) | `R` **restart from here (fork)** |
| Inspector: checkpoint contents (event number, integrated SHA, worktrees, agent cursors, snapshot size), **what restarting would discard** | `c` compare with now · `i` inspect · `m` manual checkpoint · `n` name the timeline |

Restart always asks for confirmation and shows the discard summary first.

---

### 6.18 Approvals

![Approvals](./images/tui/18-approvals.png)

**Purpose:** One place for everything that needs your decision.

| Shows | Actions |
|---|---|
| Queue: pending first (⚑), then history (✓ approved, ✗ rejected) | `↑↓` select |
| Card for the selected request: who asks, **why**, the exact change (command or diff), evidence, impact on requirements, whether it's reversible | `a` approve · `r` reject · `g` answer with guidance (free text back to the agent) |

Approval kinds: environment install/skip, doc review, sprint plan, privileged shell, network access, **test oracle change**, budget limit, debate deadlock, custom guidance, merge to main.

---

### 6.19 Advisor & supervisor

![Advisor & supervisor](./images/tui/19-advisor-supervisor.png)

**Purpose:** See expert consultations and team health.

| Shows | Actions |
|---|---|
| Consultations: when, who asked, topic, advisor model, outcome, cost | `Enter` open · `e` see the exact evidence that was sent |
| Latest advice: diagnosis, hypotheses with confidence, recommended steps, validation | `c` consult now (choose agent and topic) |
| Supervisor detectors: loops, stalls, token burn, chatter, scope creep, drift | `m` advisor model settings |
| Advisor budget for the sprint | — |

The advisor is visually separate from team agents (teal, "advise-only" label) because it never writes code.

---

### 6.20 Costs & telemetry

![Costs & telemetry](./images/tui/20-costs-telemetry.png)

**Purpose:** Know where the money and tokens go.

| Shows | Actions |
|---|---|
| Usage per agent: profile → model, input, cached, output tokens, $ and a bar | `g` group by agent / profile / provider / task / phase |
| Spend over time sparkline, cache hit rate, provider fallbacks | `b` edit budgets |
| Spend by phase | `t` open traces |
| Inspector: budgets with bars, trace tree for the selected turn (phase → task → agent turn → LLM call and tool calls with timings) | `x` export CSV |

---

### 6.21 Command palette

![Command palette](./images/tui/21-command-palette.png)

**Purpose:** Do anything without remembering keys.

- `Ctrl+P` opens it over the current screen.
- Fuzzy search over all commands, agents, tasks, checkpoints and docs.
- Shows recent commands.
- `Tab` completes arguments (agent ids, task ids, checkpoint labels).

---

## 7. Interaction patterns

### 7.1 Attention model (quiet by default)

```mermaid
flowchart LR
    E["Event"] --> C{"Needs a human decision?"}
    C -- "no" --> S["Event stream only"]
    C -- "yes" --> A["Approval created"]
    A --> H["Header ⚑ count + red"]
    A --> Q["Approvals queue"]
    A --> B{"Blocking the whole project?"}
    B -- "yes" --> T["Toast at top + terminal bell (configurable)"]
    B -- "no" --> N["No toast; only the affected agent waits"]
```

Only **blocking** items produce a toast. Everything else waits quietly in the queue while other agents continue.

### 7.2 Confirmations

| Action | Confirmation |
|---|---|
| Pause / resume project | Single key confirm (`y`) |
| Kill + restart a worker | Shows the worker's in-flight tool call; `y` |
| Restart from checkpoint | Discard summary + type the checkpoint label's first word |
| Approve test-oracle change, merge to main | Shows the diff; `y` |
| Reject anything | No confirmation; asks for an optional reason |

### 7.3 Messaging an agent

- `:dev-be-01 <text>` sends a **steering** message (interrupts after the current tool call).
- `:dev-be-01+ <text>` sends a **follow-up** (delivered when the current task step ends).
- Messages from you show in white in the agent's stream and the event log, and are stored in its session.

### 7.4 Live streaming

- Assistant text streams token by token in Agent Detail and the Meeting Room. Elsewhere it's summarised.
- Tool calls show a spinner `◐` with elapsed time. Results replace the spinner with `✓ 12ms` or `✕ error`.
- Diff rendering is incremental: hunks appear as the edit tool reports them.
- Rendering is throttled to about 30 fps. Event bursts are coalesced per panel.

### 7.5 Empty, loading and error states

| State | Pattern |
|---|---|
| Empty | One line explaining why it's empty and the key that fixes it ("No tasks yet — sprint planning starts after docs approval. `5` Documents") |
| Loading | Skeleton rows in muted colour |
| Daemon disconnected | Header badge `OFFLINE`, all panels frozen with a "reconnecting…" line; auto-retry with backoff |
| Agent crashed | Red `✕` in nav, a row in the event stream, and an inspector button `k` restart |

---

## 8. Key user flows

### 8.1 New project to first sprint

```mermaid
sequenceDiagram
    actor You
    participant TUI
    participant D as Daemon
    participant Agents

    You->>TUI: n (new project)
    TUI->>You: Wizard steps 1–6
    You->>TUI: Create
    TUI->>D: POST /projects
    D-->>TUI: preflight events
    TUI->>You: Environment screen (docker missing)
    You->>TUI: s (skip → no_docker)
    D-->>TUI: ingestion progress
    D-->>TUI: roster proposal
    You->>TUI: Enter (approve roster)
    D->>Agents: kickoff meeting
    Agents-->>TUI: meeting turns (live)
    D-->>TUI: docs generated (approval sme_doc_review)
    You->>TUI: c comment, r request changes
    Agents-->>TUI: docs v2 + diff
    You->>TUI: a approve
    D-->>TUI: sprint plan (approval sprint_plan)
    You->>TUI: approve plan
    TUI->>You: Mission control
```

### 8.2 Handling a stuck agent

```mermaid
flowchart TD
    A["Supervisor alert in events:<br/>'dev-be-01 same error 3×'"] --> B["Mission control row turns red (debugging)"]
    B --> C["Enter → Agent detail"]
    C --> D{"Your choice"}
    D -- "v" --> E["Advisor consult → advice shown inline"]
    D -- ":" --> F["Steering message with a hint"]
    D -- "R on task" --> G["Retry with a fresh session"]
    D -- "r on task" --> H["Reassign to another developer"]
    E --> I["Agent resumes in development mode"]
    F --> I
```

### 8.3 Restart from a meeting

```mermaid
flowchart LR
    A["t → Timeline"] --> B["Select 'Sprint 1 · Standup 1'"]
    B --> C["Inspector shows discard summary"]
    C --> D["R → confirm"]
    D --> E["New timeline created,<br/>old one browsable"]
    E --> F["Mission control at that point,<br/>agents resume"]
```

---

## 9. Data flow: daemon → TUI

```mermaid
sequenceDiagram
    participant TUI
    participant API as Daemon API
    participant LOG as Event log

    TUI->>API: GET /projects/:id/state
    API-->>TUI: snapshot { phase, agents, tasks, approvals, lastSeq }
    TUI->>API: GET /projects/:id/stream (SSE, from lastSeq)
    loop live
        LOG-->>API: new event (seq n)
        API-->>TUI: event n
        TUI->>TUI: reducer(store, event) → panels re-render
    end
    Note over TUI,API: connection drops
    TUI->>API: GET /projects/:id/events?after=lastSeq
    API-->>TUI: missed events
    TUI->>API: re-open SSE
```

**Client state:** one store per open project, built from the snapshot plus a reducer over events (`agents`, `tasks`, `approvals`, `meetings`, `diffs`, `costs`, `events`). Panels subscribe to slices of the store through SolidJS signals, so only affected panels redraw.

**Commands** (approve, pause, message) are plain HTTP POSTs. The UI never changes its store optimistically for state the daemon owns. It waits for the resulting event, which keeps all clients consistent.

---

## 10. TUI code structure

```text
apps/tui/
├── src/
│   ├── main.tsx                 # boot: discover daemon, open launcher
│   ├── connect.ts               # service.json discovery, auth token, SSE with resume
│   ├── store/
│   │   ├── project-store.ts     # snapshot + reducer(event)
│   │   └── selectors.ts
│   ├── theme/
│   │   ├── tokens.ts            # palette tokens (§4.1)
│   │   └── agent-colors.ts
│   ├── layout/
│   │   ├── AppShell.tsx         # header, nav, main, inspector, events, command bar
│   │   ├── Header.tsx
│   │   ├── Nav.tsx
│   │   ├── EventStream.tsx
│   │   └── CommandBar.tsx
│   ├── components/              # reusable widgets
│   │   ├── Panel.tsx  Table.tsx  Badge.tsx  ProgressBar.tsx  Sparkline.tsx
│   │   ├── DiffView.tsx         # unified + split, line numbers, syntax colours
│   │   ├── StreamView.tsx       # assistant text + tool call rows
│   │   ├── DagView.tsx          # box-drawn DAG
│   │   ├── GraphView.tsx        # layered node graph
│   │   ├── Timeline.tsx
│   │   ├── ApprovalCard.tsx
│   │   └── Palette.tsx
│   ├── screens/                 # one file per screen in §6
│   │   ├── Launcher.tsx  Wizard.tsx  Preflight.tsx  Ingestion.tsx  Roster.tsx
│   │   ├── MeetingRoom.tsx  DocumentStudio.tsx  MissionControl.tsx  AgentDetail.tsx
│   │   ├── Diffs.tsx  SprintBoard.tsx  Meetings.tsx  Git.tsx  Qa.tsx
│   │   ├── Memory.tsx  Graph.tsx  Timeline.tsx  Approvals.tsx  Advisor.tsx  Costs.tsx
│   ├── keys/
│   │   ├── keymap.ts            # defaults + user overrides
│   │   └── commands.ts          # /command registry (shared by palette and command bar)
│   └── util/format.ts           # $ / tokens / durations
└── test/
    └── reducer.test.ts          # event sequences → expected store
```

Rules:
- Screens only read from the store and call `commands.ts`. They never call the API directly.
- `components/` has no knowledge of AgileForge concepts beyond props. `DiffView` takes a unified diff string, nothing else.
- Every screen has a reducer test with a recorded event fixture, so UI logic is testable without a terminal.

---

## 11. Responsive behaviour

| Terminal width | Layout |
|---|---|
| ≥ 160 cols | Full: nav + main + inspector |
| 140–159 | Inspector narrows to 36 cols |
| 120–139 | Inspector hidden; `Tab` toggles it as an overlay |
| 100–119 | Nav collapses to hotkeys only (`1 2 3 …`); agent list moves to the header as dots |
| < 100 | "Terminal too small" screen with the current state badge and approvals count |

| Height | Layout |
|---|---|
| ≥ 40 rows | Events panel 5 rows |
| 32–39 | Events panel 2 rows |
| < 32 | Events panel hidden; `E` shows it as an overlay |

---

## 12. Accessibility and terminal compatibility

- **Colour is never the only signal.** Glyphs and words accompany every colour (`✓ done`, `⊘ blocked`, `RUNNING`).
- **Themes:** dark (default), light, and high-contrast. There is also a `NO_COLOR` mode that uses bold, underline and glyphs only.
- **Reduced motion:** spinners become static `…` and streaming text appears in chunks (`--reduced-motion`).
- **Screen readers:** `agileforge tail --plain` prints the event stream as plain lines for assistive tools, and every action available in the TUI is also a CLI command.
- **Unicode fallback:** if box-drawing or glyphs render badly, `--ascii` swaps to `+-|` boxes and `[x] [~] [ ] [!]` markers.
- **Terminals tested:** Kitty, WezTerm, iTerm2, Ghostty, Alacritty, Windows Terminal, tmux, and SSH sessions. Inline image preview (Mermaid diagrams) only where Kitty graphics, iTerm2 images or Sixel are available; elsewhere it opens the system viewer.
- **Copy:** `y` copies the selected item's text (id, path, SHA, message) using OSC 52, which works over SSH.

---

## 13. Design acceptance criteria

| Area | Criteria |
|---|---|
| Launcher | Lists projects with phase and status; recovery-needed projects are flagged with a summary |
| Setup | Wizard collects all input types; preflight shows install/skip/manual for every missing tool; roster editable before kickoff |
| Meetings | Turns stream live with evidence links; you can interject, call the judge, or decide a deadlock |
| Documents | Three docs with versions, inline comments, version diff, Mermaid validity, `$EDITOR` editing, approve |
| Live work | Every tool call is visible with timing; every file edit shows a live `+/−` diff attributed to agent and task |
| Control | Pause/resume project and single agents; message an agent; retry/reassign/cancel tasks |
| Git & QA | Worktrees, merge queue, candidate QA status and RTM all visible; integrated health always in the header area |
| Recovery | Timeline lists every checkpoint; restart forks with a discard preview; old timelines are browsable |
| Approvals | All human decisions in one queue; each card shows why, the exact change, and reversibility |
| Costs | Spend per agent/profile/provider/phase; budgets editable; traces per agent turn |
| Robustness | TUI survives daemon restarts and network drops without losing history; works at 120 × 36 |

---

## 14. Regenerating the mockups

The images in `images/tui/` are generated, not drawn by hand:

```bash
pip install rich
python3 tools/render_tui.py images/tui     # writes NN-screen.svg then converts to PNG with rsvg-convert
```

Each screen is one function in `tools/render_tui.py`. Change the sample data or layout there and re-run. The palette in that script matches §4.1.
