"""Render AgileForge TUI mockups to SVG + PNG using Rich.

Usage: python3 render_tui.py <out_dir>
"""
import re
import subprocess
import sys
from pathlib import Path

from rich import box
from rich.align import Align
from rich.console import Console, Group
from rich.layout import Layout
from rich.panel import Panel
from rich.table import Table
from rich.terminal_theme import TerminalTheme
from rich.text import Text

W, H = 160, 46

# Tokyo-night-ish palette
BG = "#1a1b26"
FG = "#c0caf5"
DIM = "#565f89"
ACC = "#7aa2f7"
GRN = "#9ece6a"
RED = "#f7768e"
YEL = "#e0af68"
PUR = "#bb9af7"
CYN = "#7dcfff"
ORG = "#ff9e64"
PNK = "#ff007c"
BRD = "#3b4261"

AGENT_COL = {
    "sm": PUR, "arch": CYN, "fe": GRN, "be": YEL, "qa": ORG, "ver": PNK, "adv": "#2ac3de", "sys": DIM, "you": "#ffffff",
}

THEME = TerminalTheme(
    (0x1A, 0x1B, 0x26), (0xC0, 0xCA, 0xF5),
    [(0x15, 0x16, 0x1E), (0xF7, 0x76, 0x8E), (0x9E, 0xCE, 0x6A), (0xE0, 0xAF, 0x68),
     (0x7A, 0xA2, 0xF7), (0xBB, 0x9A, 0xF7), (0x7D, 0xCF, 0xFF), (0xA9, 0xB1, 0xD6)],
    [(0x41, 0x48, 0x68), (0xF7, 0x76, 0x8E), (0x9E, 0xCE, 0x6A), (0xE0, 0xAF, 0x68),
     (0x7A, 0xA2, 0xF7), (0xBB, 0x9A, 0xF7), (0x7D, 0xCF, 0xFF), (0xC0, 0xCA, 0xF5)],
)

NAV = [
    ("1", "Mission Control"), ("2", "Agents"), ("3", "Meetings"), ("4", "Sprint Board"),
    ("5", "Documents"), ("6", "Diffs"), ("7", "Git"), ("8", "QA"), ("9", "Memory"),
    ("0", "Graph"), ("t", "Timeline"), ("a", "Approvals"), ("e", "Environment"),
    ("v", "Advisor"), ("$", "Costs"),
]


def P(body, title="", color=BRD, title_color=ACC, padding=(0, 1), **kw):
    return Panel(body, title=f"[bold {title_color}]{title}[/]" if title else None, title_align="left",
                 border_style=color, box=box.ROUNDED, padding=padding, **kw)


def header(screen, state="RUNNING", state_col=GRN, extra=""):
    t = Text()
    t.append(" ◆ AgileForge ", style=f"bold {BG} on {ACC}")
    t.append("  commerce-insights ", style=f"bold {FG}")
    t.append(" │ ", style=DIM)
    t.append(f"{screen}", style=f"bold {CYN}")
    t.append(" │ ", style=DIM)
    t.append("Sprint 2/4 · Day 3", style=FG)
    t.append(" │ ", style=DIM)
    t.append(f" {state} ", style=f"bold {BG} on {state_col}")
    t.append(" │ ", style=DIM)
    t.append("6 agents", style=FG)
    t.append(" │ ", style=DIM)
    t.append("$11.42 / $40", style=YEL)
    t.append(" │ ", style=DIM)
    t.append("⚑ 2 approvals", style=f"bold {RED}")
    if extra:
        t.append(" │ ", style=DIM)
        t.append(extra, style=DIM)
    return t


def nav(active):
    t = Text()
    for key, name in NAV:
        if name == active:
            t.append(f" {key} ", style=f"bold {BG} on {ACC}")
            t.append(f" {name}\n", style=f"bold {ACC}")
        else:
            t.append(f" {key} ", style=f"{DIM}")
            t.append(f" {name}\n", style=FG)
    t.append("\n")
    t.append(" AGENTS\n", style=f"bold {DIM}")
    for col, name, st in [(PUR, "scrum-master", "●"), (CYN, "architect", "●"), (GRN, "dev-fe-01", "●"),
                          (YEL, "dev-be-01", "●"), (ORG, "qa-01", "◐"), (PNK, "verifier", "○")]:
        t.append(f"  {st} ", style=col)
        t.append(f"{name}\n", style=FG)
    return P(t, padding=(0, 0))


def events(lines):
    t = Text()
    for ts, who, col, msg in lines:
        t.append(f" {ts} ", style=DIM)
        t.append(f"{who:<13}", style=f"bold {col}")
        t.append(f"{msg}\n", style=FG)
    return P(t, title="Live events  [dim](f filter · p pause scroll · enter open)[/]", padding=(0, 0))


def cmdbar(hints):
    t = Text()
    t.append(" › ", style=f"bold {ACC}")
    t.append("type / for commands, : to message an agent", style=DIM)
    t.append("   ")
    for k, v in hints:
        t.append(f" {k} ", style=f"bold {BG} on {BRD}")
        t.append(f" {v}  ", style=DIM)
    return t


DEFAULT_EVENTS = [
    ("10:42:07", "dev-be-01", YEL, "edit api/src/orders/routes.ts  +38 −4"),
    ("10:42:11", "qa-01", ORG, "run_tests candidate-0042 · 112 passed · 1 failed (test_orders_filter)"),
    ("10:42:15", "dev-fe-01", GRN, "heads_up → dev-be-01: using OrderStatus enum from contract orders-api-v1"),
    ("10:42:19", "supervisor", DIM, "dev-be-01 same error 2× (TypeError: status of undefined) — watching"),
]

DEFAULT_HINTS = [("^P", "palette"), ("space", "pause"), ("?", "help"), ("q", "quit")]


def frame(screen, main, inspector=None, ev=None, hints=None, state="RUNNING", state_col=GRN, insp_size=44):
    root = Layout()
    root.split_column(
        Layout(Align.left(header(screen, state, state_col)), name="h", size=1),
        Layout(name="body"),
        Layout(events(ev or DEFAULT_EVENTS), name="ev", size=7),
        Layout(cmdbar(hints or DEFAULT_HINTS), name="cmd", size=1),
    )
    parts = [Layout(nav(screen), name="nav", size=22), Layout(main, name="main")]
    if inspector is not None:
        parts.append(Layout(inspector, name="insp", size=insp_size))
    root["body"].split_row(*parts)
    return root


def tbl(*cols, **kw):
    t = Table(box=box.SIMPLE_HEAD, header_style=f"bold {DIM}", border_style=BRD, expand=True, pad_edge=False, **kw)
    for c in cols:
        if isinstance(c, tuple):
            t.add_column(c[0], **c[1])
        else:
            t.add_column(c)
    return t


def bar(frac, width=20, col=GRN):
    n = int(round(frac * width))
    return Text("█" * n, style=col) + Text("░" * (width - n), style=BRD)


def badge(txt, col):
    return Text(f" {txt} ", style=f"bold {BG} on {col}")


# ---------------------------------------------------------------- screens

def s_launcher():
    logo = Text(justify="center")
    logo.append("\n   ▄▀█ █▀▀ █ █   █▀▀   █▀▀ █▀█ █▀█ █▀▀ █▀▀\n", style=f"bold {ACC}")
    logo.append("   █▀█ █▄█ █ █▄▄ ██▄   █▀  █▄█ █▀▄ █▄█ ██▄\n", style=f"bold {PUR}")
    logo.append("   an agile team of agents · daemon ● running on 127.0.0.1:47321\n", style=DIM)

    actions = Text()
    for k, a, d in [("n", "New project", "problem statement + repo/folder + docs + data"),
                    ("o", "Open project", "browse existing projects"),
                    ("r", "Resume", "continue a paused or interrupted project"),
                    ("t", "Restart from checkpoint", "fork a project from any meeting / sprint point"),
                    ("d", "Doctor", "check environment, keys, tools"),
                    ("s", "Settings", "models, budgets, sandbox, keys")]:
        actions.append(f"  {k} ", style=f"bold {BG} on {ACC}")
        actions.append(f"  {a:<26}", style=f"bold {FG}")
        actions.append(f"{d}\n\n", style=DIM)

    projects = tbl("", "Project", "Phase", "Status", "Last activity", "Spend")
    rows = [
        ("›", "commerce-insights", "Sprint 2 · building", badge("RUNNING", GRN), "now", "$11.42"),
        (" ", "clause-finder-v2", "SME review", badge("PAUSED", YEL), "2h ago", "$3.10"),
        (" ", "mamba-se-dashboard", "Sprint 1 · building", badge("RECOVERY", RED), "crashed 09:12", "$6.77"),
        (" ", "german-vocab-api", "Completed", badge("DONE", ACC), "3 days ago", "$18.90"),
        (" ", "rai-telemetry-ui", "Ingesting", badge("RUNNING", GRN), "4m ago", "$0.40"),
    ]
    for r in rows:
        projects.add_row(Text(r[0], style=f"bold {ACC}"), Text(r[1], style=f"bold {FG}"), Text(r[2], style=FG), r[3],
                         Text(r[4], style=DIM), Text(r[5], style=YEL))

    recovery = Text()
    recovery.append(" mamba-se-dashboard needs recovery\n", style=f"bold {RED}")
    recovery.append(" daemon restarted · 2 tool calls with unknown outcome · 1 worktree repaired\n", style=FG)
    recovery.append("  [R] Resume safely    [T] Restart from checkpoint    [I] Inspect", style=CYN)

    body = Group(Align.center(logo), P(actions, title="Start"), P(projects, title="Projects"),
                 P(recovery, title="Attention", color=RED))
    c = Console(record=True, width=W, height=H, color_system="truecolor", force_terminal=True)
    root = Layout()
    root.split_column(Layout(body), Layout(cmdbar([("↑↓", "select"), ("enter", "open"), ("n", "new"), ("q", "quit")]), size=1))
    return root


def s_wizard():
    steps = Text()
    for i, (s, st) in enumerate([("Problem", "done"), ("Code source", "active"), ("Documents", "todo"),
                                 ("Datasets", "todo"), ("Constraints & budget", "todo"), ("Review & create", "todo")], 1):
        col = GRN if st == "done" else (ACC if st == "active" else DIM)
        mark = "✓" if st == "done" else ("▸" if st == "active" else "·")
        steps.append(f"  {mark} {i}. {s}\n", style=f"bold {col}" if st == "active" else col)

    form = Text()
    form.append("Where is the code?\n\n", style=f"bold {FG}")
    form.append("  ( ) Greenfield — start an empty repo\n", style=FG)
    form.append("  (•) GitHub URL   ", style=f"bold {ACC}")
    form.append("https://github.com/krisha/commerce-insights.git", style=f"underline {FG}")
    form.append("  ✓ reachable · 412 files · main\n", style=GRN)
    form.append("  ( ) Local folder ", style=FG)
    form.append("~/code/…\n\n", style=DIM)
    form.append("Workspace mode\n", style=f"bold {FG}")
    form.append("  (•) Isolated copy under ~/.agileforge  ", style=f"bold {ACC}")
    form.append("(recommended — your folder is never touched)\n", style=DIM)
    form.append("  ( ) In place — branches + worktrees inside your repo\n\n", style=FG)
    form.append("Problem statement (step 1)\n", style=f"bold {FG}")
    form.append("  “Build an analytics dashboard for our store: daily revenue, cohort retention,\n"
                "   top products, with role-based login. Use the orders CSV as seed data …”\n", style=DIM)
    form.append("\n  [Tab] next field   [Ctrl+E] edit in $EDITOR   [Ctrl+O] attach file   [Enter] continue →", style=CYN)

    detected = Text()
    detected.append("Detected from URL\n", style=f"bold {DIM}")
    for k, v in [("Languages", "TypeScript 61%, Python 34%"), ("Frameworks", "Next.js 14, FastAPI"),
                 ("Tests", "pytest (88), vitest (24)"), ("CI", "GitHub Actions"), ("DB", "Postgres (alembic)")]:
        detected.append(f"  {k:<11}", style=DIM)
        detected.append(f"{v}\n", style=FG)
    detected.append("\nAttached so far\n", style=f"bold {DIM}")
    detected.append("  📄 brief.md\n  📄 store-requirements.pdf\n  📊 orders_2025.csv (1.2M rows)\n", style=FG)

    main = Group(P(steps, title="New project · step 2 of 6"), P(form, title="Code source", color=ACC))
    return frame("New Project", main, P(detected, title="Preview"),
                 ev=[("10:01:02", "daemon", DIM, "url check: github.com/krisha/commerce-insights reachable"),
                     ("10:01:03", "daemon", DIM, "shallow probe: 412 files, default branch main")],
                 hints=[("tab", "next"), ("shift+tab", "back"), ("enter", "continue"), ("esc", "cancel")],
                 state="SETUP", state_col=ACC)


def s_preflight():
    t = tbl("Check", "Need", "Found", "Status", "Action")
    rows = [
        ("git", "≥ 2.40", "2.47.1", ("OK", GRN), ""),
        ("node / bun", "node 22 · bun 1.3", "node 22.11 · bun 1.3.14", ("OK", GRN), ""),
        ("python + uv", "3.11+", "3.12.4 · uv 0.5", ("OK", GRN), ""),
        ("docker", "compose v2", "not found", ("MISSING", RED), "[i]nstall  [s]kip → no_docker  [m]anual"),
        ("postgres client", "psql 15+", "not found", ("OPTIONAL", YEL), "install with docker or brew"),
        ("graphify", "≥ 0.9", "0.9.29", ("OK", GRN), ""),
        ("typescript-language-server", "any", "4.3.3", ("OK", GRN), ""),
        ("pyright", "any", "not found", ("MISSING", YEL), "[i]nstall via npm (user scope)"),
        ("ANTHROPIC_API_KEY", "dev, architect", "set", ("OK", GRN), ""),
        ("OPENAI_API_KEY", "judge", "set", ("OK", GRN), ""),
        ("sandbox (srt)", "macOS seatbelt", "available", ("OK", GRN), ""),
        ("disk free", "≥ 5 GB", "84 GB", ("OK", GRN), ""),
    ]
    for r in rows:
        t.add_row(Text(r[0], style=f"bold {FG}"), Text(r[1], style=DIM), Text(r[2], style=FG), badge(*r[3]),
                  Text(r[4], style=CYN))

    card = Text()
    card.append("docker is missing\n\n", style=f"bold {RED}")
    card.append("Needed by\n", style=f"bold {DIM}")
    card.append("  T-021 compose stack · T-024 e2e env\n\n", style=FG)
    card.append("Proposed install (macOS)\n", style=f"bold {DIM}")
    card.append("  $ brew install --cask docker\n\n", style=f"{GRN}")
    card.append("Changes\n", style=f"bold {DIM}")
    card.append("  installs Docker Desktop (system app)\n  reversible: yes (brew uninstall)\n\n", style=FG)
    card.append("If you skip\n", style=f"bold {DIM}")
    card.append("  degraded mode no_docker:\n  local Postgres via brew, compose tasks\n  deferred to review\n\n", style=FG)
    card.append(" [i] Install ", style=f"bold {BG} on {GRN}")
    card.append("  ")
    card.append(" [s] Skip ", style=f"bold {BG} on {YEL}")
    card.append("  ")
    card.append(" [m] I'll do it ", style=f"bold {BG} on {BRD}")
    card.append("\n\n [c] custom instruction…", style=CYN)

    main = Group(P(t, title="Environment preflight · macOS 15.1 arm64 · zsh"),
                 P(Text("  10 OK · 2 missing · 1 optional      Project can start in degraded mode if you skip docker.",
                        style=FG), title="Summary"))
    return frame("Environment", main, P(card, title="Approval needed", color=RED),
                 ev=[("10:03:10", "env", DIM, "scan complete: 13 checks"),
                     ("10:03:10", "env", RED, "missing: docker (needed by 2 planned tasks)"),
                     ("10:03:11", "env", YEL, "missing: pyright (LSP for python) — fallback: mypy output")],
                 hints=[("i", "install"), ("s", "skip"), ("m", "manual"), ("r", "re-check")],
                 state="PREFLIGHT", state_col=YEL)


def s_ingestion():
    steps = Table.grid(padding=(0, 2), expand=True)
    steps.add_column()
    steps.add_column()
    steps.add_column(justify="right")
    for name, frac, note, col in [
        ("Clone + baseline", 1.0, "412 files · branch integrated created", GRN),
        ("Graphify: code (tree-sitter)", 1.0, "3,921 nodes · 11,204 edges · 14 communities", GRN),
        ("Graphify: docs semantic pass", 0.62, "store-requirements.pdf p.18/29 · profile cheap", ACC),
        ("Datasets (DuckDB)", 1.0, "orders_2025.csv · 1,204,331 rows · 14 cols", GRN),
        ("Doc chunks + FTS + embeddings", 0.35, "212/604 chunks", ACC),
        ("Vault: index.md · hot.md", 0.0, "waiting", DIM),
    ]:
        steps.add_row(Text(name, style=f"bold {FG}"), bar(frac, 34, col), Text(note, style=DIM))

    gr = Text()
    gr.append("God nodes (most connected)\n", style=f"bold {DIM}")
    for n, d in [("api/app.py:create_app", 87), ("web/lib/api.ts:apiClient", 64), ("api/db/session.py:get_db", 58),
                 ("web/components/Table.tsx", 41)]:
        gr.append(f"  ◉ {n:<32}", style=CYN)
        gr.append(f"degree {d}\n", style=DIM)
    gr.append("\nCommunities\n", style=f"bold {DIM}")
    for n, s in [("auth & sessions", 312), ("orders domain", 488), ("analytics queries", 271), ("web dashboard", 903)]:
        gr.append(f"  ▪ {n:<22}", style=PUR)
        gr.append(f"{s} nodes\n", style=DIM)

    ds = Text()
    ds.append("orders_2025.csv\n", style=f"bold {FG}")
    for c, ty, nul in [("order_id", "BIGINT", "0%"), ("customer_id", "BIGINT", "0%"), ("status", "VARCHAR", "0.2%"),
                       ("total_cents", "INTEGER", "0%"), ("created_at", "TIMESTAMP", "0%"), ("coupon", "VARCHAR", "71%")]:
        ds.append(f"  {c:<13}", style=CYN)
        ds.append(f"{ty:<10}", style=FG)
        ds.append(f"null {nul}\n", style=DIM)
    ds.append("\n  status: paid 81% · refunded 6% · pending 13%\n", style=DIM)

    main = Group(P(steps, title="Ingestion pipeline"), P(gr, title="Code graph"))
    return frame("Ingestion", main, P(ds, title="Dataset profile"),
                 ev=[("10:05:40", "ingest", DIM, "graphify extract done in 41s (cache: 0 hits)"),
                     ("10:05:52", "ingest", DIM, "duckdb SUMMARIZE orders_2025.csv done"),
                     ("10:06:03", "ingest", ACC, "semantic pass: store-requirements.pdf page 18")],
                 hints=[("g", "open graph"), ("d", "datasets"), ("space", "pause")],
                 state="INGESTING", state_col=ACC)


def s_team():
    score = Text()
    score.append("Complexity 6.4 / 10  ", style=f"bold {YEL}")
    score.append("→ 3 developers, max 2 parallel tasks\n\n", style=FG)
    for k, w, v in [("Layers (UI, API, DB, data)", "25%", 0.8), ("Codebase size", "20%", 0.55), ("Coupling", "20%", 0.62),
                    ("Data / schema", "15%", 0.7), ("Integrations", "10%", 0.4), ("Infra", "10%", 0.5)]:
        score.append(f"  {k:<28}", style=FG)
        score.append(f"{w:>4}  ", style=DIM)
        score.append_text(bar(v, 24, YEL))
        score.append("\n")
    score.append("\n  high coupling in analytics ↔ orders → parallel cap kept at 2", style=DIM)

    t = tbl("", "Agent", "Role", "Lane", "Skills", "Model profile")
    for col, a, r, l, s, m in [
        (PUR, "scrum-master", "Scrum Master", "—", "agile-ceremonies", "dev"),
        (CYN, "architect", "Architect / Judge", "—", "docs-mermaid, db-postgres-migrations", "architect · judge"),
        (GRN, "dev-fe-01", "Developer", "frontend", "frontend-nextjs, testing-playwright", "dev"),
        (YEL, "dev-be-01", "Developer", "backend", "backend-fastapi, db-postgres-migrations", "dev"),
        (CYN, "dev-data-01", "Developer", "data", "data-duckdb, backend-fastapi", "dev"),
        (ORG, "qa-01", "QA", "tests", "testing-pytest, testing-playwright", "dev"),
        (PNK, "verifier", "Verifier", "—", "—", "judge"),
    ]:
        t.add_row(Text("●", style=col), Text(a, style=f"bold {FG}"), Text(r, style=FG), Text(l, style=DIM),
                  Text(s, style=CYN), Text(m, style=DIM))

    tip = Text()
    tip.append("You can change the roster before kickoff.\n\n", style=FG)
    tip.append("  + add developer\n  − remove agent\n  e edit skills / lane\n  m change model profile\n\n", style=CYN)
    tip.append("Profiles map to models in\n~/.agileforge/llm.yaml\n\n", style=DIM)
    tip.append("  dev       → claude-sonnet\n  architect → claude-opus\n  judge     → gpt-5\n  cheap     → gemini-flash\n",
               style=FG)
    tip.append("\n [enter] Approve roster & start kickoff", style=f"bold {GRN}")
    main = Group(P(score, title="Team sizing"), P(t, title="Proposed roster"))
    return frame("Agents", main, P(tip, title="Edit"), state="TEAM FORMING", state_col=PUR,
                 hints=[("+", "add"), ("−", "remove"), ("e", "edit"), ("enter", "approve")])


def turn(who, col, txt, ev=None, tag=None):
    t = Text()
    t.append(f"{who}", style=f"bold {col}")
    if tag:
        t.append(f"  {tag}", style=DIM)
    t.append("\n")
    t.append(txt + "\n", style=FG)
    if ev:
        t.append(f"  ↳ evidence: {ev}\n", style=DIM)
    return t


def s_meeting():
    log = Group(
        Text("─ Round 2 · Q3: Where do analytics aggregates live? ─────────────────────────────", style=DIM),
        turn("architect", CYN, "Materialised views in Postgres refreshed every 15 min. Keeps API thin; one source of truth.",
             "graph: analytics queries community (271 nodes), dataset orders_2025 1.2M rows", "position A"),
        turn("dev-data-01", CYN, "DuckDB over parquet snapshots for cohorts; Postgres MV only for daily revenue. Cohort SQL\n"
             "on 1.2M rows in PG took 4.8s in my probe, DuckDB 0.3s.", "probe: /private/probes/cohort.sql (shared as artifact)",
             "position B"),
        turn("dev-be-01", YEL, "Agree with B for cohorts but worried about two query engines in the API. Propose a\n"
             "single AnalyticsService interface so the engine is swappable.", "contract draft: analytics-service-v1", "amend B"),
        turn("dev-fe-01", GRN, "Frontend only needs the contract shape; prefer B+amend if p95 < 500ms.", None, "neutral"),
        Text("─ Judge decision pending (round 2 of 3) ───────────────────────────────────────", style=DIM),
    )
    agenda = Text()
    agenda.append("Kickoff · open questions\n", style=f"bold {DIM}")
    for st, q in [("✓", "Q1 Auth: session vs JWT"), ("✓", "Q2 ORM: SQLAlchemy 2"), ("▸", "Q3 Analytics engine"),
                  ("·", "Q4 Charts library"), ("·", "Q5 Seeding strategy"), ("·", "Q6 Deployment target")]:
        col = GRN if st == "✓" else (ACC if st == "▸" else DIM)
        agenda.append(f"  {st} {q}\n", style=col)
    agenda.append("\nParticipants\n", style=f"bold {DIM}")
    for col, n, s in [(PUR, "scrum-master", "chair"), (CYN, "architect", "speaking"), (CYN, "dev-data-01", "done"),
                      (YEL, "dev-be-01", "done"), (GRN, "dev-fe-01", "done"), (PNK, "judge (gpt-5)", "waiting")]:
        agenda.append(f"  ● ", style=col)
        agenda.append(f"{n:<16}", style=FG)
        agenda.append(f"{s}\n", style=DIM)
    agenda.append("\nRound 2 / 3   ·   tokens 41k   ·   $0.62\n", style=DIM)
    agenda.append("\n [j] ask judge now\n [i] interject as SME\n [d] deadlock → decide myself\n", style=CYN)
    return frame("Meetings", P(log, title="Meeting room · kickoff · contextId=kickoff"), P(agenda, title="Agenda"),
                 ev=[("10:31:02", "dev-data-01", CYN, "artifact shared: cohort-probe-results.md"),
                     ("10:31:40", "dev-be-01", YEL, "contract_propose analytics-service-v1 (draft)"),
                     ("10:31:58", "scrum-master", PUR, "round 2 closed for Q3 → sending to judge")],
                 state="KICKOFF", state_col=PUR, hints=[("j", "judge"), ("i", "interject"), ("d", "decide"), ("↑↓", "scroll")])


def s_docs():
    tabs = Text()
    tabs.append(" PRD.md v2 ", style=f"bold {BG} on {ACC}")
    tabs.append("  TECHNICAL_APPROACH.md v2  ", style=FG)
    tabs.append("  DESIGN.md v1  ", style=FG)
    tabs.append("     status: ", style=DIM)
    tabs.append(" IN REVIEW ", style=f"bold {BG} on {YEL}")

    doc = Text()
    doc.append("## 4. Functional requirements\n\n", style=f"bold {ACC}")
    doc.append("REQ-004  ", style=f"bold {CYN}")
    doc.append("Store admins can view daily revenue for any date range.\n", style=FG)
    doc.append("         AC: chart + table; range ≤ 2 years; p95 < 500 ms\n", style=DIM)
    doc.append("REQ-005  ", style=f"bold {CYN}")
    doc.append("Cohort retention by signup month (12 × 12 matrix).\n", style=FG)
    doc.append("         AC: matches reference SQL on seed data ±0.1%\n", style=DIM)
    doc.append("  💬 you: ", style=f"bold {YEL}")
    doc.append("also weekly cohorts please\n", style=YEL)
    doc.append("REQ-006  ", style=f"bold {CYN}")
    doc.append("Top products by revenue and units, filter by category.\n\n", style=FG)
    doc.append("```mermaid\n", style=DIM)
    doc.append("flowchart LR\n  Admin --> Dashboard --> AnalyticsService\n  AnalyticsService --> PG[(Postgres MV)]\n"
               "  AnalyticsService --> DK[(DuckDB parquet)]\n", style=GRN)
    doc.append("```\n", style=DIM)
    doc.append("  ✓ mermaid valid · rendered preview: [p]\n", style=GRN)

    diff = Text()
    diff.append("Changes v1 → v2\n", style=f"bold {DIM}")
    diff.append("@@ §4 Functional requirements @@\n", style=PUR)
    diff.append("- REQ-005 Cohort retention by signup month.\n", style=RED)
    diff.append("+ REQ-005 Cohort retention by signup month\n", style=GRN)
    diff.append("+         (12 × 12 matrix).\n", style=GRN)
    diff.append("+         AC: matches reference SQL ±0.1%\n", style=GRN)
    diff.append("\nConsistency\n", style=f"bold {DIM}")
    diff.append("  ✓ every REQ in TA and DESIGN\n  ✓ ER tables ⊆ DDL\n  ✗ REQ-006 has no screen in DESIGN\n", style=FG)
    diff.append("\nYour actions\n", style=f"bold {DIM}")
    diff.append("  [a] approve all three\n  [c] comment on section\n  [e] edit in $EDITOR\n  [r] request changes\n  [v] compare versions\n",
                style=CYN)
    return frame("Documents", P(Group(tabs, Text(""), doc), title="Document Studio"), P(diff, title="Review"),
                 ev=[("11:02:15", "architect", CYN, "DESIGN.md v1: 6 mermaid blocks valid"),
                     ("11:02:20", "docs", RED, "consistency: REQ-006 missing from DESIGN screens"),
                     ("11:02:31", "you", "#ffffff", "comment on PRD §4 REQ-005: 'also weekly cohorts please'")],
                 state="SME REVIEW", state_col=YEL,
                 hints=[("a", "approve"), ("c", "comment"), ("e", "edit"), ("r", "request changes"), ("tab", "next doc")])


def s_mission():
    stat = Table.grid(expand=True, padding=(0, 2))
    for _ in range(4):
        stat.add_column()
    def tile(label, val, col, sub):
        t = Text()
        t.append(f"{label}\n", style=DIM)
        t.append(f"{val}\n", style=f"bold {col}")
        t.append(sub, style=DIM)
        return P(t)
    stat.add_row(tile("Sprint 2 progress", "7 / 12 tasks", GRN, "▇▇▇▇▇▇▇░░░░░ 58%"),
                 tile("integrated", "a91c3e2  ● green", GRN, "QA 113/113 · 4m ago"),
                 tile("Spend", "$11.42 of $40", YEL, "sprint $4.10 / $10"),
                 tile("Needs you", "2 approvals", RED, "docker install · test oracle"))

    t = tbl("", "Agent", "Mode", "Task", "Doing now", "Ctx", "$")
    for col, a, m, tk, now, ctx, cost in [
        (PUR, "scrum-master", "meeting", "—", "preparing standup 2", "18%", "0.88"),
        (CYN, "architect", "review", "C-orders-api-v1", "reviewing contract change from dev-be-01", "31%", "2.10"),
        (GRN, "dev-fe-01", "development", "T-016 Orders UI", "edit web/app/orders/page.tsx", "44%", "2.35"),
        (YEL, "dev-be-01", "debugging", "T-014 Orders API", "run_tests api/test/orders -k filter", "61%", "3.02"),
        (CYN, "dev-data-01", "development", "T-019 Cohorts", "dataset_query cohort matrix", "27%", "1.44"),
        (ORG, "qa-01", "development", "QA lane", "writing acceptance tests T-019", "22%", "1.20"),
        (PNK, "verifier", "idle", "—", "sleeping until review", "—", "0.43"),
    ]:
        mc = RED if m == "debugging" else (PUR if m in ("meeting", "review") else FG)
        t.add_row(Text("●", style=col), Text(a, style=f"bold {FG}"), Text(m, style=mc), Text(tk, style=CYN),
                  Text(now, style=FG), Text(ctx, style=DIM), Text(cost, style=YEL))

    dag = Text(no_wrap=True, overflow="crop")
    dag.append("  T-009 ✓ ──▶ T-015 ✓ ──▶ T-014 ◐ ──┐\n", style=FG)
    dag.append("                                    ├──▶ T-018 ·  E2E checkout\n", style=FG)
    dag.append("  T-012 ✓ ──────────────▶ T-016 ◐ ──┘\n", style=FG)
    dag.append("  T-017 ✓      T-019 ◐ ──▶ T-020 ·      T-021 ⊘ blocked: no_docker?\n", style=FG)
    dag.append("\n  ✓ done  ◐ working  · queued  ⊘ blocked      parallel now: T-014 ∥ T-016 (contract orders-api-v1 AGREED)",
               style=DIM)

    insp = Text()
    insp.append("Attention\n", style=f"bold {RED}")
    insp.append("  ⚑ env_install docker  (T-021)\n", style=FG)
    insp.append("  ⚑ test_oracle_change  (qa-01 wants\n    to relax test_orders_filter)\n\n", style=FG)
    insp.append("Supervisor\n", style=f"bold {YEL}")
    insp.append("  dev-be-01 same error 2×\n  → debugging mode (auto)\n  → advisor next if 3×\n\n", style=FG)
    insp.append("Merge queue\n", style=f"bold {DIM}")
    insp.append("  1. T-015 merged ✓ 10:21\n  2. T-014 ◐ waiting tests\n\n", style=FG)
    insp.append("Next ceremony\n", style=f"bold {DIM}")
    insp.append("  Standup 2 after 1 more merge\n  Sprint review: tomorrow 10:00\n", style=FG)
    main = Group(stat, P(t, title="Team"), P(dag, title="Sprint 2 task graph"))
    return frame("Mission Control", main, P(insp, title="Inspector"))


def s_agent():
    head = Text()
    head.append("dev-be-01", style=f"bold {YEL}")
    head.append("  Developer · backend · ", style=FG)
    head.append(" DEBUGGING ", style=f"bold {BG} on {RED}")
    head.append("  (was development)   task ", style=DIM)
    head.append("T-014 Orders API", style=CYN)
    head.append("   worktree .agileforge/worktrees/dev-be-01   model claude-sonnet (dev)", style=DIM)

    stream = Text()
    stream.append("assistant ", style=f"bold {YEL}")
    stream.append("The filter test fails because `status` is read before the query\n"
                  "param is parsed. I'll move the enum coercion into the dependency.\n\n", style=FG)
    stream.append("▸ tool read ", style=f"bold {CYN}")
    stream.append("api/src/orders/routes.ts  (lines 1-80)  ", style=FG)
    stream.append("✓ 3ms\n", style=GRN)
    stream.append("▸ tool lsp_references ", style=f"bold {CYN}")
    stream.append("OrderStatus  ", style=FG)
    stream.append("✓ 9 refs in 4 files\n", style=GRN)
    stream.append("▸ tool edit ", style=f"bold {CYN}")
    stream.append("api/src/orders/routes.ts  ", style=FG)
    stream.append("lease ✓ api/src/orders/**  ", style=DIM)
    stream.append("+6 −3\n", style=YEL)

    diff = Text(no_wrap=True, overflow="crop")
    diff.append("--- a/api/src/orders/routes.ts\n", style=RED)
    diff.append("+++ b/api/src/orders/routes.ts\n", style=GRN)
    diff.append("@@ -31,9 +31,12 @@ router.get(\"/orders\", async (req, res) => {\n", style=PUR)
    diff.append("   const db = await getDb();\n", style=FG)
    diff.append("-  const status = req.query.status.toUpperCase();\n", style=RED)
    diff.append("-  const rows = await db.orders.list({ status });\n", style=RED)
    diff.append("+  const parsed = ListOrdersQuery.safeParse(req.query);\n", style=GRN)
    diff.append("+  if (!parsed.success) {\n", style=GRN)
    diff.append("+    return res.status(400).json({ error: parsed.error.flatten() });\n", style=GRN)
    diff.append("+  }\n", style=GRN)
    diff.append("+  const rows = await db.orders.list({ status: parsed.data.status });\n", style=GRN)
    diff.append("   res.json({ items: rows });\n", style=FG)

    stream2 = Text()
    stream2.append("▸ tool shell ", style=f"bold {CYN}")
    stream2.append("bun test api/test/orders -t filter  ", style=FG)
    stream2.append("◐ running 4.2s …\n", style=ACC)
    stream2.append("  ✓ lists orders (12ms)\n  ✓ filters by status=paid (18ms)\n", style=GRN)

    insp = Text()
    insp.append("Session\n", style=f"bold {DIM}")
    insp.append("  turns 37 · ctx 61% (122k/200k)\n  compaction at 80%\n  tokens in 410k · out 22k\n  cost $3.02\n\n",
                style=FG)
    insp.append("Leases\n", style=f"bold {DIM}")
    insp.append("  api/src/orders/**   exp 28m\n  api/test/orders/**  exp 28m\n\n", style=FG)
    insp.append("Contract\n", style=f"bold {DIM}")
    insp.append("  orders-api-v1  AGREED\n  consumers: dev-fe-01\n\n", style=FG)
    insp.append("Private memory (owner only)\n", style=f"bold {DIM}")
    insp.append("  hyp: enum coercion order\n  note: pg enum needs migration?\n\n", style=FG)
    insp.append("Mode history\n", style=f"bold {DIM}")
    insp.append("  10:02 development\n  10:38 debugging (supervisor)\n\n", style=FG)
    insp.append(" [:] message agent  [p] pause\n [v] ask advisor     [k] kill+restart\n", style=CYN)

    main = Group(P(head), P(Group(stream, P(diff, title="live diff", color=BRD), stream2), title="Stream"))
    return frame("Agents", main, P(insp, title="Inspector"),
                 hints=[(":", "message"), ("p", "pause agent"), ("v", "advisor"), ("d", "full diff"), ("esc", "back")])


def s_diffs():
    files = Text()
    files.append("Uncommitted (worktrees)\n", style=f"bold {DIM}")
    for col, a, f, s in [(YEL, "be-01", "api/src/orders/routes.ts", "+6 −3"),
                         (YEL, "be-01", "api/src/orders/schema.ts", "+14 −0"),
                         (GRN, "fe-01", "web/app/orders/page.tsx", "+52 −8"),
                         (GRN, "fe-01", "web/lib/api/orders.ts", "+21 −2")]:
        files.append("  ● ", style=col)
        files.append(f"{a:<6}", style=DIM)
        files.append(f"{f:<30}", style=FG)
        files.append(f"{s}\n", style=YEL)
    files.append("\nMerged today (integrated)\n", style=f"bold {DIM}")
    for f, s in [("api/db/migrations/0007_orders.py", "+88"), ("api/src/orders/repo.py", "+64 −12")]:
        files.append(f"  ✓ {f:<36}", style=FG)
        files.append(f"{s}\n", style=GRN)

    diff = Text(no_wrap=True, overflow="crop")
    diff.append("web/app/orders/page.tsx", style=f"bold {FG}")
    diff.append("   dev-fe-01 · T-016 · uncommitted · ", style=DIM)
    diff.append("split view [s]\n", style=CYN)
    diff.append("@@ -12,8 +12,24 @@ export default function OrdersPage() {\n", style=PUR)
    lines = [
        (" ", "  const [status, setStatus] = useState<OrderStatus | \"ALL\">(\"ALL\");"),
        ("-", "  const data = useFetch(\"/api/orders\");"),
        ("+", "  const { data, error, isLoading } = useOrders({"),
        ("+", "    status: status === \"ALL\" ? undefined : status,"),
        ("+", "  });"),
        (" ", ""),
        ("+", "  if (error) return <ErrorState error={error} />;"),
        ("+", "  if (isLoading) return <TableSkeleton rows={8} />;"),
        (" ", "  return ("),
        (" ", "    <Page title=\"Orders\">"),
        ("+", "      <StatusFilter value={status} onChange={setStatus} />"),
        (" ", "      <OrdersTable rows={data.items} />"),
    ]
    n = 12
    for sign, l in lines:
        col = GRN if sign == "+" else (RED if sign == "-" else FG)
        diff.append(f"{n:>4} ", style=DIM)
        diff.append(f"{sign} {l}\n", style=col)
        if sign != "-":
            n += 1

    insp = Text()
    insp.append("Attribution\n", style=f"bold {DIM}")
    insp.append("  agent  dev-fe-01\n  task   T-016 Orders UI\n  reqs   REQ-004\n  tool   edit · call c_8812\n\n", style=FG)
    insp.append("Ownership\n", style=f"bold {DIM}")
    insp.append("  lease web/app/orders/** ✓\n  no other agent touching\n\n", style=FG)
    insp.append("Contract check\n", style=f"bold {DIM}")
    insp.append("  useOrders() matches\n  orders-api-v1 ✓ (tsc)\n\n", style=GRN)
    insp.append("Filters\n", style=f"bold {DIM}")
    insp.append("  [u] uncommitted [c] committed\n  [m] merged [r] reverted\n  [a] by agent [t] by task\n", style=CYN)
    main = Group(P(files, title="Changed files"), P(diff, title="Diff"))
    return frame("Diffs", main, P(insp, title="Inspector"), hints=[("j/k", "next hunk"), ("s", "split"), ("f", "full file"), ("b", "blame")])


def s_board():
    cols = Table(box=box.SIMPLE, expand=True, show_header=True, header_style=f"bold {DIM}", border_style=BRD)
    for c in ["BLOCKED", "QUEUED", "WORKING", "MERGING / QA", "DONE"]:
        cols.add_column(c, ratio=1)

    def card(tid, title, who, col, extra=""):
        t = Text()
        t.append(f"{tid} ", style=f"bold {CYN}")
        t.append(f"{title}\n", style=f"bold {FG}")
        t.append("● ", style=col)
        t.append(f"{who}", style=DIM)
        if extra:
            t.append(f"\n{extra}", style=DIM)
        return P(t, color=BRD)

    cols.add_row(card("T-021", "Compose stack", "devops?", RED, "⊘ no_docker approval"),
                 card("T-018", "E2E checkout", "qa-01", ORG, "needs T-014, T-016"),
                 card("T-014", "Orders API", "dev-be-01", YEL, "debugging · 37 turns"),
                 card("T-017", "Revenue MV", "dev-data-01", CYN, "candidate-0041 · QA ◐"),
                 card("T-009", "DB migration", "dev-be-01", YEL, "a1f9c20"))
    cols.add_row("", card("T-020", "Cohort API", "dev-data-01", CYN, "needs T-019"),
                 card("T-016", "Orders UI", "dev-fe-01", GRN, "∥ with T-014 via contract"),
                 "", card("T-015", "Orders repo", "dev-be-01", YEL, "c77b1d4"))
    cols.add_row("", card("T-022", "Weekly cohorts", "unassigned", DIM, "new from SME comment"),
                 card("T-019", "Cohort matrix", "dev-data-01", CYN, "dataset_query"),
                 "", card("T-012", "Auth UI", "dev-fe-01", GRN, "9e02a11"))

    insp = Text()
    insp.append("T-014  Orders API\n", style=f"bold {CYN}")
    insp.append("  stage    working\n  lane     backend\n  reqs     REQ-004, REQ-005\n  deps     T-009 ✓ T-015 ✓\n"
                "  contract orders-api-v1 AGREED\n  paths    api/src/orders/**\n           api/test/orders/**\n  est      M\n\n",
                style=FG)
    insp.append("Acceptance\n", style=f"bold {DIM}")
    insp.append("  ☐ POST /orders → 201\n  ☑ GET /orders?status=\n  ☐ 400 on bad status\n\n", style=FG)
    insp.append("Actions\n", style=f"bold {DIM}")
    insp.append("  [r] reassign  [x] cancel\n  [R] retry fresh  [o] open agent\n", style=CYN)
    sprint = Text()
    sprint.append("Sprint 2 goal: ", style=DIM)
    sprint.append("orders end-to-end + cohort matrix", style=f"bold {FG}")
    sprint.append("     capacity 12 · committed 12 · done 7 · ", style=DIM)
    sprint.append("velocity S1 9", style=FG)
    return frame("Sprint Board", Group(P(sprint), P(cols, title="Board  [dim](g: graph view · l: list view)[/]")),
                 P(insp, title="Task"), hints=[("g", "DAG view"), ("enter", "open"), ("r", "reassign"), ("n", "new task")])


def s_standup():
    t = tbl("Agent", "Done since last", "Doing next", "Blockers")
    for col, a, d, n, b in [
        (GRN, "dev-fe-01", "T-012 Auth UI merged", "T-016 filters + empty states", "none"),
        (YEL, "dev-be-01", "T-015 repo layer merged", "T-014 fix filter bug, then POST", "flaky enum coercion (debugging)"),
        (CYN, "dev-data-01", "T-017 revenue MV in QA", "T-019 cohort matrix", "none"),
        (ORG, "qa-01", "acceptance tests T-014/T-016", "T-019 tests", "wants to relax 1 test → asked SME"),
        (CYN, "architect", "reviewed contract v1.1", "ER update for weekly cohorts", "none"),
    ]:
        t.add_row(Text(a, style=f"bold {col}"), Text(d, style=FG), Text(n, style=FG),
                  Text(b, style=RED if b != "none" else DIM))

    summ = Text()
    summ.append("Scrum Master summary\n", style=f"bold {PUR}")
    summ.append("  On track for 10/12. Risk: T-014 debugging for 40 min; supervisor will call the advisor on the\n"
                "  next repeat. New item T-022 (weekly cohorts) from your PRD comment goes to backlog, not this sprint.\n",
                style=FG)
    summ.append("\n  Decisions\n", style=f"bold {DIM}")
    summ.append("   • qa-01's oracle change waits for you (Approvals)\n   • dev-fe-01 to pair-review T-014 contract use\n",
                style=FG)
    insp = Text()
    insp.append("Standup 1 · Sprint 2\n", style=f"bold {DIM}")
    insp.append("  10:40 · 3m 12s · $0.21\n  trigger: 3 merges\n\n", style=FG)
    insp.append("Saved as\n", style=f"bold {DIM}")
    insp.append("  sprints/sprint-02/\n  standups/standup-01.md\n\n", style=CYN)
    insp.append("Checkpoint\n", style=f"bold {DIM}")
    insp.append("  ckpt_s2_su1 created ✓\n  restartable from here\n\n", style=GRN)
    insp.append("Other meetings\n", style=f"bold {DIM}")
    insp.append("  ▸ Kickoff (decided)\n  ▸ Sprint 1 review\n  ▸ Sprint 1 retro\n  ▸ Sprint 2 planning\n", style=FG)
    return frame("Meetings", Group(P(t, title="Standup 1 · Sprint 2"), P(summ)), P(insp, title="Meeting"),
                 hints=[("enter", "open doc"), ("←→", "prev/next meeting"), ("t", "restart from here")])


def s_git():
    br = Text()
    br.append("integrated  ", style=f"bold {GRN}")
    br.append("a91c3e2  ", style=CYN)
    br.append("● green  QA 113/113  ", style=GRN)
    br.append("(stable since 10:21)\n\n", style=DIM)
    br.append("  * a91c3e2  feat(T-015): orders repository layer           dev-be-01    10:21\n", style=FG)
    br.append("  * 7d20b9f  feat(T-017): revenue materialised view         dev-data-01  09:58\n", style=FG)
    br.append("  * 9e02a11  feat(T-012): auth screens                      dev-fe-01    09:30\n", style=FG)
    br.append("  * a1f9c20  feat(T-009): orders migration                  dev-be-01    Sprint 1\n", style=FG)

    wt = tbl("Worktree", "Branch", "Base", "Ahead", "Dirty", "Agent")
    for w, b, base, a, d, col, ag in [
        ("…/dev-be-01", "af/T-014-orders-api", "a91c3e2", "3", "2 files", YEL, "dev-be-01"),
        ("…/dev-fe-01", "af/T-016-orders-ui", "a91c3e2", "2", "2 files", GRN, "dev-fe-01"),
        ("…/dev-data-01", "af/T-019-cohorts", "7d20b9f ⚠", "1", "0", CYN, "dev-data-01"),
        ("…/qa-01", "af/qa/acceptance", "a91c3e2", "4", "1 file", ORG, "qa-01"),
    ]:
        wt.add_row(Text(w, style=FG), Text(b, style=CYN), Text(base, style=YEL if "⚠" in base else DIM), Text(a, style=FG),
                   Text(d, style=DIM), Text(ag, style=f"bold {col}"))

    q = Text()
    q.append("Merge queue\n", style=f"bold {DIM}")
    q.append("  1 ", style=f"bold {BG} on {ACC}")
    q.append(" T-017 → candidate-0041\n    merge-tree ✓ clean\n    QA ◐ 88/113\n\n", style=FG)
    q.append("  2 ", style=f"bold {BG} on {BRD}")
    q.append(" T-014 (not requested yet)\n\n", style=DIM)
    q.append("Conflicts\n", style=f"bold {DIM}")
    q.append("  none\n\n", style=GRN)
    q.append("Rebase hints\n", style=f"bold {DIM}")
    q.append("  dev-data-01 base is 1 behind\n  integrated → suggested rebase\n\n", style=YEL)
    q.append("Shadow refs\n", style=f"bold {DIM}")
    q.append("  refs/agileforge/checkpoints/*\n  23 checkpoints\n", style=FG)
    return frame("Git", Group(P(br, title="Integrated branch"), P(wt, title="Worktrees")), P(q, title="Integration"),
                 hints=[("enter", "open branch"), ("d", "diff vs integrated"), ("l", "log"), ("m", "merge queue")])


def s_qa():
    runs = tbl("Run", "Target", "Suite", "Result", "Time")
    for r, tg, s, res, col, tm in [
        ("#0042", "candidate T-014", "full + acceptance", "112 ✓  1 ✗", RED, "1m 48s"),
        ("#0041", "candidate T-017", "full + acceptance", "◐ 88/113", ACC, "running"),
        ("#0040", "candidate T-015", "full + contract", "113 ✓", GRN, "1m 40s"),
        ("#0039", "candidate T-012", "full + e2e(auth)", "101 ✓", GRN, "2m 02s"),
    ]:
        runs.add_row(Text(r, style=CYN), Text(tg, style=FG), Text(s, style=DIM), Text(res, style=f"bold {col}"),
                     Text(tm, style=DIM))

    fail = Text()
    fail.append("✗ test_orders_filter[status=refunded]\n", style=f"bold {RED}")
    fail.append("  AssertionError: expected 3 items, got 0\n", style=FG)
    fail.append("  api/test/orders/test_list.py:44\n", style=DIM)
    fail.append("  → reopened T-014 for dev-be-01 (debugging mode)\n", style=YEL)

    rtm = tbl("REQ", "Tasks", "Tests", "Status")
    for rq, tk, ts, st, col in [
        ("REQ-001", "T-003 T-012", "8", "MET", GRN), ("REQ-002", "T-005", "5", "MET", GRN),
        ("REQ-004", "T-014 T-016 T-017", "11", "PARTIAL", YEL), ("REQ-005", "T-019 T-020", "4", "IN PROGRESS", ACC),
        ("REQ-006", "—", "0", "NOT STARTED", DIM), ("REQ-007", "T-021", "2", "BLOCKED", RED),
    ]:
        rtm.add_row(Text(rq, style=f"bold {CYN}"), Text(tk, style=FG), Text(ts, style=DIM), badge(st, col))

    insp = Text()
    insp.append("Flaky tests\n", style=f"bold {DIM}")
    insp.append("  test_session_refresh\n  (passed on retry · fix task T-023)\n\n", style=FG)
    insp.append("Oracle change request\n", style=f"bold {RED}")
    insp.append("  qa-01 wants to change\n  expected count 3 → 2\n  in test_orders_filter\n  → needs your approval\n\n", style=FG)
    insp.append("Verifier\n", style=f"bold {DIM}")
    insp.append("  next run at sprint review\n  last: 2/7 REQs MET\n", style=FG)
    return frame("QA", Group(P(runs, title="QA runs"), P(fail, title="Failure #0042", color=RED), P(rtm, title="Requirements traceability")),
                 P(insp, title="Inspector"), hints=[("enter", "open run"), ("l", "logs"), ("v", "run verifier"), ("r", "re-run")])


def s_memory():
    tree = Text()
    tree.append("PROJECT  (.team-memory)\n", style=f"bold {ACC}")
    for i, (n, c) in enumerate([("hot.md", "37 facts"), ("constraints.md", "9 rules"), ("docs/", "PRD v2 · TA v2 · DESIGN v1"),
                                ("decisions/", "12 active · 3 superseded"), ("contracts/", "4"), ("sprints/", "S1, S2"),
                                ("datasets/", "1"), ("graph/", "graph.json")]):
        tree.append(f"  ├ {n:<16}", style=FG)
        tree.append(f"{c}\n", style=DIM)
    tree.append("\nPRIVATE  (owner only)\n", style=f"bold {PUR}")
    for a, c, col in [("dev-be-01", "14 notes", YEL), ("dev-fe-01", "9 notes", GRN), ("dev-data-01", "6 notes", CYN),
                      ("architect", "11 notes", CYN)]:
        tree.append("  ├ ", style=FG)
        tree.append(f"{a:<16}", style=col)
        tree.append(f"{c}  🔒\n", style=DIM)
    tree.append("\nPROMOTION QUEUE\n", style=f"bold {YEL}")
    tree.append("  ▸ dev-data-01: 'cohort SQL\n    faster in DuckDB (0.3s)'\n", style=FG)

    note = Text()
    note.append("decisions/dec-0007-analytics-engine.md\n", style=f"bold {FG}")
    note.append("id dec-0007 · type decision · status ", style=DIM)
    note.append("active", style=GRN)
    note.append(" · provenance debate_judge · valid_from 2026-11-21 10:34\n\n", style=DIM)
    note.append("Decision: ", style=f"bold {FG}")
    note.append("Postgres MV for daily revenue; DuckDB over parquet snapshots for cohorts,\n"
                "behind a single AnalyticsService interface ([[contract-analytics-service-v1]]).\n\n", style=FG)
    note.append("Why: ", style=f"bold {FG}")
    note.append("cohort probe 4.8s (PG) vs 0.3s (DuckDB) on 1.2M rows; keeps API swappable.\n", style=FG)
    note.append("Dissent: ", style=f"bold {FG}")
    note.append("architect preferred PG-only for operational simplicity.\n", style=FG)
    note.append("Supersedes: ", style=f"bold {FG}")
    note.append("[[dec-0003-pg-only-analytics]]\n", style=CYN)

    search = Text()
    search.append("🔍 ", style=FG)
    search.append("cohort retention", style=f"underline {FG}")
    search.append("   hybrid: FTS + vectors · 8 hits\n", style=DIM)
    for s, p in [("0.91", "decisions/dec-0007 …"), ("0.84", "docs/PRD.md §4 REQ-005"), ("0.77", "datasets/orders_2025.md"),
                 ("0.70", "sprints/s2/standup-01.md")]:
        search.append(f"  {s}  ", style=YEL)
        search.append(f"{p}\n", style=FG)

    insp = Text()
    insp.append("Linter\n", style=f"bold {DIM}")
    insp.append("  ✓ 0 dead links\n  ✓ 0 orphans\n  ✓ hot.md 118/120 lines\n\n", style=GRN)
    insp.append("Quarantined\n", style=f"bold {DIM}")
    insp.append("  1 fact from store-requirements.pdf\n  awaiting code/test or SME\n\n", style=YEL)
    insp.append("Retrieval budget per turn\n", style=f"bold {DIM}")
    insp.append("  always 1.5k · graph 2k\n  search 3k · private 1k\n", style=FG)
    return frame("Memory", Group(P(Group(search), title="Search"), P(note, title="Note")), P(Group(tree, Text(""), insp), title="Vault"),
                 insp_size=46, hints=[("/", "search"), ("enter", "open"), ("p", "promotion queue"), ("h", "history")])


def s_graph():
    g = Text(no_wrap=True, overflow="crop")
    art = [
        ("                         ┌──────────────────────┐", DIM),
        ("                         │ REQ-005 cohorts      │", PUR),
        ("                         └──────────┬───────────┘", DIM),
        ("                                    │ SATISFIED_BY", DIM),
        ("        ┌───────────────────────────┼───────────────────────────┐", DIM),
        ("  ┌─────┴──────┐             ┌──────┴───────┐            ┌──────┴──────┐", DIM),
        ("  │ T-019      │             │ T-020        │            │ test_cohort │", CYN),
        ("  └─────┬──────┘             └──────┬───────┘            └──────┬──────┘", DIM),
        ("        │ MODIFIES                  │ MODIFIES                  │ TESTS", DIM),
        ("  ┌─────┴──────────────┐   ┌────────┴────────────┐     ┌────────┴──────────┐", DIM),
        ("  │ analytics/cohort.py│◀──│ api/routes/cohort.py│     │ AnalyticsService  │", GRN),
        ("  └─────┬──────────────┘   └─────────────────────┘     └────────┬──────────┘", DIM),
        ("        │ CALLS                                                 │ IMPLEMENTS", DIM),
        ("  ┌─────┴──────────────┐                               ┌────────┴──────────┐", DIM),
        ("  │ duckdb_engine.py   │◀──────────────────────────────│ ◉ engine registry │", YEL),
        ("  └────────────────────┘           USES                └───────────────────┘", DIM),
    ]
    for l, c in art:
        g.append(l + "\n", style=c)
    g.append("\n  community: analytics queries (271 nodes) · depth 3 · 14 of 3,921 nodes shown", style=DIM)

    insp = Text()
    insp.append("◉ engine registry\n", style=f"bold {YEL}")
    insp.append("  file analytics/engines/__init__.py\n  L12-48 · degree 23\n  community analytics\n  edge EXTRACTED (AST)\n\n", style=FG)
    insp.append("Touched by\n", style=f"bold {DIM}")
    insp.append("  dev-data-01 (T-019) 2h ago\n\n", style=FG)
    insp.append("Blast radius (2 hops)\n", style=f"bold {DIM}")
    insp.append("  9 files · 2 tests · 1 contract\n\n", style=FG)
    insp.append("Views\n", style=f"bold {DIM}")
    insp.append("  [1] code  [2] requirements→code\n  [3] agents→tasks  [4] decisions\n\n", style=CYN)
    insp.append("  [p] shortest path  [n] neighbours\n  [o] open file  [/] find node\n", style=CYN)
    return frame("Graph", P(g, title="Knowledge graph · requirements → code"), P(insp, title="Node"),
                 hints=[("hjkl", "move"), ("enter", "expand"), ("p", "path"), ("1-4", "views")])


def s_timeline():
    tl = Text(no_wrap=True, overflow="crop")
    items = [
        ("●", "project_start", "Project created", "Nov 21 10:00", ACC, ""),
        ("●", "post_ingestion", "Ingestion complete", "10:07", ACC, ""),
        ("●", "post_kickoff_debate", "Kickoff decided (6 decisions)", "10:52", PUR, ""),
        ("●", "sme_docs_approved", "PRD v2 · TA v2 · DESIGN v2 approved", "11:40", GRN, ""),
        ("●", "sprint_start", "Sprint 1 start", "11:45", ACC, ""),
        ("●", "standup_complete", "Sprint 1 · Standup 1", "12:30", ACC, ""),
        ("●", "task_merged", "T-009 merged + QA ✓", "13:02", GRN, ""),
        ("●", "sprint_review", "Sprint 1 review", "15:10", PUR, ""),
        ("●", "sprint_retro_complete", "Sprint 1 retro", "15:25", PUR, ""),
        ("●", "sprint_start", "Sprint 2 start", "09:00 (Nov 22)", ACC, ""),
        ("◆", "standup_complete", "Sprint 2 · Standup 1", "10:40", YEL, "  ◀ selected"),
        ("○", "now", "now", "10:42", DIM, ""),
    ]
    for i, (dot, kind, label, ts, col, sel) in enumerate(items):
        tl.append(f"  {dot} ", style=f"bold {col}")
        tl.append(f"{label:<40}", style=f"bold {FG}" if sel else FG)
        tl.append(f"{kind:<24}", style=DIM)
        tl.append(f"{ts}", style=DIM)
        tl.append(f"{sel}\n", style=f"bold {YEL}")
        if i < len(items) - 1:
            tl.append("  │\n", style=BRD)
    tl.append("\n  forks: ", style=DIM)
    tl.append("timeline 'try-jwt' from Kickoff (abandoned)\n", style=PUR)

    insp = Text()
    insp.append("Sprint 2 · Standup 1\n", style=f"bold {YEL}")
    insp.append("  ckpt_s2_su1 · event #18,204\n  integrated a91c3e2\n  4 worktrees · 7 agent cursors\n  db snapshot 3.1 MB\n\n", style=FG)
    insp.append("Restarting here discards\n", style=f"bold {RED}")
    insp.append("  2 min of work\n  0 merges · 1 tool call in flight\n\n", style=FG)
    insp.append("Old timeline is kept and\nbrowsable (read-only).\n\n", style=DIM)
    insp.append(" [R] Restart from here (fork) ", style=f"bold {BG} on {YEL}")
    insp.append("\n\n [i] inspect  [c] compare with now\n [n] name this timeline\n", style=CYN)
    return frame("Timeline", P(tl, title="Checkpoints · timeline main"), P(insp, title="Checkpoint"),
                 hints=[("↑↓", "select"), ("R", "restart (fork)"), ("c", "compare"), ("m", "manual checkpoint")])


def s_approvals():
    q = Text()
    q.append("  ⚑ ", style=f"bold {RED}")
    q.append("test_oracle_change", style=f"bold {FG}")
    q.append("    qa-01 · T-014 · 3 min ago\n", style=DIM)
    q.append("  ⚑ ", style=f"bold {RED}")
    q.append("env_install docker", style=f"bold {FG}")
    q.append("    env · T-021 · 40 min ago\n", style=DIM)
    q.append("  ✓ ", style=GRN)
    q.append("sme_doc_review", style=FG)
    q.append("        approved 11:40\n", style=DIM)
    q.append("  ✓ ", style=GRN)
    q.append("privileged_shell", style=FG)
    q.append("      approved: npm i -D vitest\n", style=DIM)
    q.append("  ✗ ", style=RED)
    q.append("network_access", style=FG)
    q.append("        rejected: fetch npm mirror\n", style=DIM)

    card = Text()
    card.append("qa-01 wants to change a test expectation\n\n", style=f"bold {FG}")
    card.append("Why it's asking\n", style=f"bold {DIM}")
    card.append("  Seed data has only 2 refunded orders in range; the test assumed 3.\n"
                "  Changing an oracle can hide real bugs, so this always needs you.\n\n", style=FG)
    card.append("Proposed change  api/test/orders/test_list.py\n", style=f"bold {DIM}")
    card.append("@@ -41,7 +41,7 @@\n", style=PUR)
    card.append("-    assert len(body[\"items\"]) == 3\n", style=RED)
    card.append("+    assert len(body[\"items\"]) == 2\n", style=GRN)
    card.append("\nEvidence\n", style=f"bold {DIM}")
    card.append("  dataset_query: SELECT count(*) … status='refunded' → 2\n\n", style=FG)
    card.append("Impact: affects REQ-004 AC · reversible: yes\n\n", style=DIM)
    card.append(" [a] Approve ", style=f"bold {BG} on {GRN}")
    card.append("  ")
    card.append(" [r] Reject ", style=f"bold {BG} on {RED}")
    card.append("  ")
    card.append(" [g] Answer with guidance… ", style=f"bold {BG} on {BRD}")
    return frame("Approvals", Group(P(q, title="Approval queue · 2 pending"), P(card, title="test_oracle_change", color=RED)),
                 None, hints=[("a", "approve"), ("r", "reject"), ("g", "guidance"), ("↑↓", "select")])


def s_advisor():
    t = tbl("When", "From", "Topic", "Model", "Outcome", "$")
    for w, f, tp, m, o, col, c in [
        ("10:44", "dev-be-01", "debugging · enum filter", "claude-opus (advisor)", "◐ in progress", ACC, "0.31"),
        ("Nov 21", "architect", "architecture · analytics engine", "claude-opus", "resolved", GRN, "0.48"),
        ("Nov 21", "dev-fe-01", "performance · table render", "claude-opus", "partially", YEL, "0.22"),
    ]:
        t.add_row(Text(w, style=DIM), Text(f, style=FG), Text(tp, style=FG), Text(m, style=DIM), Text(o, style=col),
                  Text(c, style=YEL))

    adv = Text()
    adv.append("Advice · dev-be-01 · T-014\n\n", style=f"bold {ACC}")
    adv.append("Diagnosis  ", style=f"bold {FG}")
    adv.append("The DB enum stores lowercase values; the API coerces to uppercase.\n\n", style=FG)
    adv.append("Hypotheses\n", style=f"bold {DIM}")
    adv.append("  1. case mismatch between pg enum and zod enum      HIGH\n", style=FG)
    adv.append("  2. seed data uses 'refund' not 'refunded'           LOW\n\n", style=FG)
    adv.append("Recommended steps\n", style=f"bold {DIM}")
    adv.append("  • normalise case in ListOrdersQuery (z.enum + transform)\n  • add a test for mixed-case input\n\n", style=FG)
    adv.append("Validation  ", style=f"bold {DIM}")
    adv.append("test_orders_filter[*] all pass; no new LSP diagnostics\n", style=FG)

    sup = Text()
    sup.append("Supervisor\n", style=f"bold {YEL}")
    for d, s, col in [("loops", "1 watching (dev-be-01)", YEL), ("stalls", "0", GRN), ("token burn", "0", GRN),
                      ("chatter", "0", GRN), ("scope creep", "0", GRN), ("drift", "0", GRN)]:
        sup.append(f"  {d:<12}", style=FG)
        sup.append(f"{s}\n", style=col)
    sup.append("\nAdvisor budget (sprint)\n", style=f"bold {DIM}")
    sup.append("  calls 3 / 6   ", style=FG)
    sup.append_text(bar(0.5, 12, ACC))
    sup.append("\n  spend $1.01 / $3.00\n", style=FG)
    sup.append("\n [c] consult advisor now\n [m] advisor model settings\n", style=CYN)
    return frame("Advisor", Group(P(t, title="Consultations"), P(adv, title="Latest advice (advise-only, no write tools)")),
                 P(sup, title="Health"), hints=[("enter", "open"), ("c", "consult"), ("e", "evidence sent")])


def s_costs():
    t = tbl("Agent", "Profile → model", "In", "Cached", "Out", "$", "")
    rows = [("dev-be-01", "dev → claude-sonnet", "410k", "290k", "22k", 3.02, YEL),
            ("dev-fe-01", "dev → claude-sonnet", "322k", "240k", "19k", 2.35, GRN),
            ("architect", "architect → claude-opus", "88k", "40k", "9k", 2.10, CYN),
            ("dev-data-01", "dev → claude-sonnet", "190k", "120k", "11k", 1.44, CYN),
            ("qa-01", "dev → claude-sonnet", "160k", "110k", "14k", 1.20, ORG),
            ("advisor", "advisor → claude-opus", "31k", "0", "4k", 1.01, ACC),
            ("judge", "judge → gpt-5", "54k", "0", "6k", 0.62, PNK),
            ("utility", "cheap → gemini-flash", "120k", "0", "8k", 0.11, DIM)]
    mx = max(r[5] for r in rows)
    for a, m, i, c, o, usd, col in rows:
        t.add_row(Text(a, style=f"bold {col}"), Text(m, style=DIM), Text(i, style=FG), Text(c, style=DIM), Text(o, style=FG),
                  Text(f"{usd:.2f}", style=YEL), bar(usd / mx, 18, col))

    spark = Text()
    spark.append("Spend per hour  ", style=DIM)
    spark.append("▁▂▂▃▅▇▆▄▃▂▃▅▆▅▃", style=YEL)
    spark.append("   cache hit 61%   fallbacks 2 (anthropic 529 → openrouter)\n", style=DIM)
    spark.append("By phase  ", style=DIM)
    spark.append("ingest $0.40 · kickoff $1.92 · docs $1.05 · sprint1 $3.95 · sprint2 $4.10", style=FG)

    insp = Text()
    insp.append("Budgets\n", style=f"bold {DIM}")
    insp.append("  project  $11.42 / $40\n  ", style=FG)
    insp.append_text(bar(11.42 / 40, 20, YEL))
    insp.append("\n  sprint 2 $4.10 / $10\n  ", style=FG)
    insp.append_text(bar(0.41, 20, YEL))
    insp.append("\n\nTrace (selected turn)\n", style=f"bold {DIM}")
    insp.append("  phase sprint_active\n   └ task T-014\n     └ agent dev-be-01 turn 37\n       ├ llm 2.1s 8.2k→640\n"
                "       ├ tool edit 4ms\n       └ tool shell 4.2s\n", style=FG)
    return frame("Costs", Group(P(t, title="Usage by agent"), P(spark)), P(insp, title="Budgets & traces"),
                 hints=[("g", "group by"), ("b", "edit budgets"), ("t", "traces"), ("x", "export csv")])


def s_palette():
    pal = Text()
    pal.append(" › rest", style=f"bold {FG}")
    pal.append("█\n\n", style=ACC)
    for k, d, sel in [("/restart <checkpoint>", "fork the project from a checkpoint", True),
                      ("/agent restart <id>", "kill and restart one worker from its cursor", False),
                      ("/retry <task>", "retry a task with a fresh session", False),
                      ("/resume", "resume a paused project", False),
                      ("/rebase <agent>", "ask an agent to rebase onto integrated", False)]:
        if sel:
            pal.append(f"  {k:<26}", style=f"bold {BG} on {ACC}")
            pal.append(f"  {d}\n", style=f"bold {ACC}")
        else:
            pal.append(f"  {k:<26}", style=f"bold {FG}")
            pal.append(f"  {d}\n", style=DIM)
    pal.append("\n  ↑↓ select · enter run · tab complete · esc close\n", style=DIM)
    recent = Text()
    recent.append("Recent\n", style=f"bold {DIM}")
    for r in ["/pause", "/agent message dev-be-01 \"check enum casing\"", "/checkpoint \"before refactor\"", "/qa run"]:
        recent.append(f"  {r}\n", style=FG)
    recent.append("\nAll commands: /help · grouped by project, agents, tasks, git, memory, checkpoints\n", style=DIM)
    behind = Text("")
    main = Group(Text(""), Align.center(P(Group(pal, recent), title="Command palette  Ctrl+P", color=ACC, width=86)), behind)
    return frame("Mission Control", main, None)


SCREENS = [
    ("01-launcher", "Launcher", s_launcher),
    ("02-new-project-wizard", "New project wizard", s_wizard),
    ("03-environment-preflight", "Environment preflight", s_preflight),
    ("04-ingestion", "Ingestion", s_ingestion),
    ("05-team-roster", "Team roster", s_team),
    ("06-meeting-room", "Meeting room (kickoff debate)", s_meeting),
    ("07-document-studio", "Document studio", s_docs),
    ("08-mission-control", "Mission control", s_mission),
    ("09-agent-detail", "Agent detail", s_agent),
    ("10-diff-viewer", "Diff viewer", s_diffs),
    ("11-sprint-board", "Sprint board", s_board),
    ("12-standup", "Standup", s_standup),
    ("13-git-integration", "Git & integration", s_git),
    ("14-qa-verification", "QA & verification", s_qa),
    ("15-memory-explorer", "Memory explorer", s_memory),
    ("16-knowledge-graph", "Knowledge graph", s_graph),
    ("17-checkpoint-timeline", "Checkpoint timeline", s_timeline),
    ("18-approvals", "Approvals", s_approvals),
    ("19-advisor-supervisor", "Advisor & supervisor", s_advisor),
    ("20-costs-telemetry", "Costs & telemetry", s_costs),
    ("21-command-palette", "Command palette", s_palette),
]


def render(out_dir: Path):
    out_dir.mkdir(parents=True, exist_ok=True)
    for slug, title, fn in SCREENS:
        console = Console(record=True, width=W, height=H, color_system="truecolor", force_terminal=True,
                          legacy_windows=False, file=open("/dev/null", "w"))
        result = fn()
        if False:
            base, overlay = result
            # render base, then overlay by drawing overlay lines over base lines where overlay has content
            c1 = Console(width=W, height=H, color_system="truecolor", force_terminal=True, file=open("/dev/null", "w"))
            base_lines = c1.render_lines(base, c1.options.update(height=H), pad=True)
            over_lines = c1.render_lines(overlay, c1.options.update(height=H), pad=True)
            from rich.segment import Segment
            merged = []
            for bl, ol in zip(base_lines, over_lines):
                otext = "".join(s.text for s in ol)
                if otext.strip():
                    # keep base outside overlay columns [41:119], dim base
                    left = Segment.adjust_line_length(list(Segment.split_and_crop_lines(bl, W))[0], W)
                    cut_l, _ = _split_at(left, (W - 78) // 2)
                    _, cut_r = _split_at(left, (W - 78) // 2 + 78)
                    mid_full = ol
                    _, mid = _split_at(mid_full, (W - 78) // 2)
                    mid, _ = _split_at(mid, 78)
                    merged.append(_dim(cut_l) + mid + _dim(cut_r))
                else:
                    merged.append(_dim(bl))
            for line in merged:
                console.print(Segments(line), end="\n")
        else:
            console.print(result, height=H)
        svg_path = out_dir / f"{slug}.svg"
        console.save_svg(str(svg_path), title=f"AgileForge — {title}", theme=THEME)
        svg = svg_path.read_text()
        svg = re.sub(r"font-family:\s*Fira Code[^;\"]*", "font-family: 'DejaVu Sans Mono', monospace", svg)
        svg = re.sub(r"@font-face\s*{[^}]*}", "", svg)
        svg_path.write_text(svg)
        png_path = out_dir / f"{slug}.png"
        subprocess.run(["rsvg-convert", "-z", "1.4", "-o", str(png_path), str(svg_path)], check=True)
        print("rendered", png_path)


class Segments:
    def __init__(self, segs):
        self.segs = segs

    def __rich_console__(self, console, options):
        yield from self.segs


def _split_at(segs, col):
    from rich.segment import Segment
    left, right, n = [], [], 0
    for s in segs:
        if n >= col:
            right.append(s)
            continue
        if n + len(s.text) <= col:
            left.append(s)
            n += len(s.text)
        else:
            k = col - n
            left.append(Segment(s.text[:k], s.style))
            right.append(Segment(s.text[k:], s.style))
            n = col
    return left, right


def _dim(segs):
    from rich.segment import Segment
    from rich.style import Style
    return [Segment(s.text, (s.style or Style()) + Style(dim=True)) for s in segs]


if __name__ == "__main__":
    render(Path(sys.argv[1]))
