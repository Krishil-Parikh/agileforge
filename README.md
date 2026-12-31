# virtualpod (AgileForge)

An autonomous software team that runs the full Agile lifecycle — Scrum Master, specialist developer agents, QA and a
final verifier — from a problem statement to verified, merged code, observable and controllable from a web app.

## Install (once)

Windows (PowerShell), from this folder:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

macOS / Linux:

```bash
bash scripts/install.sh
```

The installer checks Bun and git, installs dependencies, adds the `virtualpod` command to your PATH, and walks you
through connecting a model:

- **Gemini** (recommended): paste a free key from <https://aistudio.google.com/apikey>. It is checked with Google
  before it is saved. Setup chains every Gemini Flash model your key can use; each has its own free daily quota.
- **OpenRouter** (optional, many models): copy `.env.example` to `.env`, set `OPENROUTER_API_KEY=key_1,key_2`, then run
  `virtualpod setup --openrouter --model <id>`. When a key is rate limited or out of credits, the next one takes over.
- **Ollama** (optional, local, no quota): install from <https://ollama.com> and `ollama pull qwen2.5-coder:7b`.

## Use

```text
virtualpod                 open the web app (first run walks you through setup)
virtualpod web --port N    the same on another port (default 4600)
virtualpod tui             the terminal app
virtualpod setup           change the Gemini key / rebuild the model chain (re-run any time)
virtualpod setup --openrouter [--model <id>]   put an OpenRouter model first, using the keys in .env
virtualpod doctor          check this machine
virtualpod logs [--full]   every LLM, tool and memory call with its complete input and output
virtualpod help            all commands
```

The web app runs on this computer only (`127.0.0.1`). It has a page for your projects, one to start a new one, and four
views of each project:

- **GenUI**: the current phase on one screen, from preparation and kickoff to the finished result.
- **Control plane**: the team, its delegation graph, transcript, documents and memory.
- **Standup**: every meeting as a call you can follow, answer and replay.
- **Workbench**: board, decisions, documents, team, code, quality, activity, memory, oversight, costs, timeline and logs.

`Ctrl+K` opens the command palette, which goes to any page and runs any `virtualpod` command.

## Logs

Everything the team does is traced in full under `~/.agileforge/projects/<id>/logs/trace/` (one JSON line per call,
credentials redacted):

- **LLM calls**: the exact system prompt, messages, tools and parameters sent, and the full answer, reasoning, tool
  calls, model used and token usage.
- **Tool calls**: complete arguments and complete result, plus whether policy allowed it or you approved it.
- **Memory calls**: the query (search, notes, graph, datasets) and exactly what came back.

Browse them in the web app (Workbench, Logs) or with `virtualpod logs --full`, `--kind llm|tool|memory`, `--grep <text>`, `--follow`.
`AF_TRACE=0` turns tracing off.

## Where things live

`~/.agileforge/`: `keys.json` (your key, never sent to agents), `llm.yaml` (model chain), `models.json`,
`projects/<id>/` (each project's repo, memory, logs), `logs/daemon.log` (the background service).

## Design docs

See [`docs/technical_approach.md`](docs/technical_approach.md), [`docs/design.md`](docs/design.md) and the build plan
in [`docs/plan/`](docs/plan/README.md).
