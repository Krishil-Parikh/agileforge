# Commit & Push Protocol (two accounts)

## Identities

| Alias | GitHub login | Role | Commit identity |
|---|---|---|---|
| **A** | `Krishil-Parikh` | Repo owner (creates the private repo) | `Krishil-Parikh <160652475+Krishil-Parikh@users.noreply.github.com>` |
| **B** | `krishamaisheri` | Collaborator (write access) | `krishamaisheri <160758063+krishamaisheri@users.noreply.github.com>` |

Both accounts are already logged in to `gh` on this machine (keyring). Using the noreply emails means each commit links to the right GitHub profile without exposing a personal email.

## Ownership (who commits what)

The split is by package, so both accounts commit in every phase and the history reads like a real two-person team.

| A — Krishil-Parikh | B — krishamaisheri |
|---|---|
| `packages/llm`, `harness`, `tools`, `sandbox`, `policy`, `kernel` | `apps/tui` (all screens), `packages/docs`, `memory`, `ingest` |
| `packages/store`, `events`, `gitops`, `checkpoints`, `scheduler`, `contracts` | `packages/agile`, `qa`, `env`, `telemetry`, `agents` (profiles/skills/prompts) |
| `apps/daemon`, `apps/worker`, `packages/a2a`, `orchestrator` | `apps/cli`, `profiles/`, `skills/`, `prompts/`, `evals/` |
| `vendor/pi`, `vendor/oh-my-pi`, `vendor/sandbox-runtime`, `vendor/deepseek-harness`, `vendor/dsh-superagent` | `vendor/opencode`, `vendor/deepagents` |

Cross-cutting fixes are committed by whichever account owns the package being changed. Every phase file tags each task with its owner, **A** or **B**.

## Helper script (created in P0)

`scripts/commit-as.sh <A|B> "<message>" [paths...]` does the following:

1. `git add` the given paths (or the already-staged set).
2. `git -c user.name=… -c user.email=… commit` with the alias identity. The message ends with the attribution trailer below.
3. `gh auth switch -u <login>`, then `git push` (`gh` is the git credential helper, so the push is authenticated as that account).
4. `gh auth switch -u Krishil-Parikh`, so the default account is always restored afterwards.

## Message format

TA §17.3 style, using the phase and task id instead of an agent task id:

```text
feat(llm): add ollama provider streaming normaliser

Phase: P2
Task: P2-05
Provenance: vendor/pi/ai (none)        # only when vendored code is touched

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

Types: `feat`, `fix`, `chore`, `vendor`, `test`, `docs`, `refactor`, `ci`.

`vendor(<source>): copy <unit> @ <sha>` commits contain **only** copied files, their LICENSE and the PROVENANCE row. They contain no edits. The adapting change comes in a separate follow-up commit, so `git diff` shows exactly what was changed from upstream.

## Cadence

- One checklist item = one commit, usually 50–300 changed lines.
- Push after every commit. If CI is slow, push at least every 3 commits.
- Branching: work happens on `main` for P0–P3. From P4 on, each phase gets a branch `phase/NN-name`, with a PR at the end of the phase that the *other* account reviews and merges. This keeps `main` green and gives each phase a clean audit trail.
- Tag each milestone: `m0` … `m9`, `v1.0.0`.
