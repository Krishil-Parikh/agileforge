# AgileForge — Technical Approach

> An autonomous software team that runs the full Agile lifecycle: a Scrum Master, specialist developer agents, QA and a final verifier. It goes from a business SME's problem statement to verified, merged code, and you can watch and control every step from a terminal UI.

| | |
|---|---|
| **Document** | Technical Approach (v1.0) |
| **Companion** | [`design.md`](./design.md): TUI design, every screen, interaction model |
| **Stack** | TypeScript on Bun (Node 22+ compatible), SQLite, Git, Google A2A v1.0, MCP |
| **Code strategy** | Copy and adapt MIT/Apache code from existing harnesses into `vendor/`, with provenance recorded |
| **Hard rule** | **Everything to do with LLMs lives in one folder: `packages/llm/`.** Nothing else talks to a model provider. |
| **Codename** | AgileForge (rename freely; it is only used in package scopes and paths) |

---

## Table of contents

1. [Summary](#1-summary)
2. [Goals and non-goals](#2-goals-and-non-goals)
3. [Principles](#3-principles)
4. [System architecture](#4-system-architecture)
5. [Process model](#5-process-model)
6. [Repository layout and module rules](#6-repository-layout-and-module-rules)
7. [The `llm/` package](#7-the-llm-package)
8. [Harness reuse map: what to copy from where](#8-harness-reuse-map-what-to-copy-from-where)
9. [The worker harness](#9-the-worker-harness)
10. [Agents: roles, profiles, skills and modes](#10-agents-roles-profiles-skills-and-modes)
11. [Project lifecycle](#11-project-lifecycle)
12. [Intake and ingestion](#12-intake-and-ingestion)
13. [Memory](#13-memory)
14. [Team sizing and skill selection](#14-team-sizing-and-skill-selection)
15. [Kickoff, debate and the three documents](#15-kickoff-debate-and-the-three-documents)
16. [Sprint engine](#16-sprint-engine)
17. [Git workflow and integration](#17-git-workflow-and-integration)
18. [Agent communication (A2A + event log)](#18-agent-communication-a2a--event-log)
19. [QA and final verification](#19-qa-and-final-verification)
20. [Advisor layer and supervisor](#20-advisor-layer-and-supervisor)
21. [Environment intelligence and approvals](#21-environment-intelligence-and-approvals)
22. [Security and sandboxing](#22-security-and-sandboxing)
23. [Persistence: the control database](#23-persistence-the-control-database)
24. [Checkpoints, pause, resume and restart](#24-checkpoints-pause-resume-and-restart)
25. [Observability](#25-observability)
26. [Daemon API (what the TUI talks to)](#26-daemon-api-what-the-tui-talks-to)
27. [Testing and evaluation](#27-testing-and-evaluation)
28. [Roadmap](#28-roadmap)
29. [Risks and mitigations](#29-risks-and-mitigations)
30. [Appendix](#30-appendix)

---

## 1. Summary

AgileForge works like a small software company made of agents:

1. **Intake.** An SME provides a problem statement, plus any documents, datasets, a GitHub URL or a local folder.
2. **Understanding.** The system checks your machine (preflight), clones or opens the code, builds a code knowledge graph (Graphify), profiles datasets and indexes documents into **project memory**.
3. **Team forming.** A complexity score decides how many developer agents to create and which skills each mounts (frontend, backend, DevOps, data and so on).
4. **Kickoff debate.** The agents debate in fixed rounds until a judge agent decides. The output is three documents: `PRD.md`, `TECHNICAL_APPROACH.md` and `DESIGN.md`, with Mermaid diagrams throughout.
5. **SME gate.** You accept the documents, ask for changes, or edit them yourself.
6. **Build.** The work runs as sprints. Each sprint has a task graph that decides what runs in parallel and what waits. Parallel tasks only start after agents agree on **contracts** (API, schema and type shapes) and take **file leases**. Every agent works in its own git worktree. Merges go into an `integrated` branch, and QA tests every new integrated state.
7. **Ceremonies.** Standups, sprint review, retrospective and backlog grooming all happen and are written up as documents.
8. **Verification.** A verifier agent checks the final code against the PRD by running real tests. It decides whether the project is done.
9. **Control.** Pause and resume work at any point. You can restart from any checkpoint (every meeting is one), which creates a new timeline without destroying the old one.

This document merges the two earlier proposals:

| Taken from "AgileForge" (Doc A) | Taken from "FORGE" (Doc B) | New in this version |
|---|---|---|
| Contract-first parallelism + file leases | Advisor layer (stronger model, advises only) | TypeScript base with a copy-from-harness map |
| Checkpoint = git shadow ref + SQLite snapshot + session cursors | Persistent agent identity with switchable modes | One `packages/llm/` folder for everything LLM |
| Tool-call crash states (`NOT_STARTED` … `OUTCOME_UNKNOWN`) | Supervisor (loop and stall detection) | Debate protocol with fixed rounds and a judge |
| Dual-layer memory, poisoning quarantine | Full TUI spec and screens | Restart is always a fork, never destructive |
| Degraded modes (for example `no_docker`) | Phased roadmap, orchestrator owns state | Build order: one agent working end to end first |
| SQLite control-plane schema | Failure classification | Testing AgileForge itself on a fixed task set |

---

## 2. Goals and non-goals

### Goals

- Support both greenfield projects and existing codebases (GitHub URL or local path).
- Run the full Agile lifecycle with written records: kickoff, PRD, design, backlog, sprints, standups, review, retro, verification.
- Run safe parallel development: no silent clobbering, no "integrated is broken" surprises.
- Keep two kinds of memory (project and agent-private) with clear rules about what crosses between them.
- Make pause, resume and restart-from-any-checkpoint reliable even after a crash.
- Make the environment self-sufficient: detect what is missing, offer to install it, let you skip it, and never let one missing tool cascade into a failed project.
- Give you full observability: every tool call, every `+++ / ---` diff, every message, cost and token.
- Make modules swappable (model provider, sandbox, TUI, graph engine) without touching the rest.

### Non-goals (v1)

- Deploying to production. The system stops at "verified on the integrated branch".
- Running across multiple machines or Kubernetes. One machine, one daemon.
- Using claude.ai or ChatGPT consumer subscriptions as a backend. API keys only.
- Training or fine-tuning models.
- More than four concurrent developer agents.

---

## 3. Principles

| # | Principle | What it means in code |
|---|---|---|
| P1 | **The orchestrator owns state, LLMs don't** | Every state change goes through the daemon's store with a transaction. An agent *proposes*, the daemon *decides*. |
| P2 | **One LLM folder** | Only `packages/llm` may import a provider SDK or make a network call to a model. This is enforced by a lint rule (§6.4). |
| P3 | **Small modules, each with a front door** | Every package exposes one `src/index.ts`. Other packages import only from that file, never deep paths. |
| P4 | **Interfaces before implementations** | Each swappable thing (provider, sandbox, graph engine, edit strategy, TUI) is an interface with one or more adapters. |
| P5 | **Parallelism is a cost, not a default** | Run tasks sequentially unless the task graph and file leases prove they are independent. |
| P6 | **Git is the source of truth for code** | Memory and graphs are derived views. If they disagree with Git, Git wins and the view is rebuilt. |
| P7 | **Everything important is a checkpoint** | Meetings, merges and approvals create a restorable snapshot. |
| P8 | **Fail soft** | Missing tools become *degraded modes*, not crashes. Every failure is classified, retried with a changed plan, or escalated to you. |
| P9 | **Readable over clever** | Files under ~300 lines, explicit names, no magic dependency injection. A newcomer should understand a module from its `index.ts` and `README.md`. |
| P10 | **Copied code is labelled** | Everything copied lives in `vendor/<source>/` with its licence and a `PROVENANCE.md` entry (repo, commit, path, what was changed). |

---

## 4. System architecture

AgileForge has five layers. Each one only talks to the layer next to it.

```mermaid
flowchart TB
    subgraph L1["1. Surface"]
        TUI["TUI client<br/>apps/tui"]
        CLI["CLI<br/>apps/cli"]
    end

    subgraph L2["2. Control plane (daemon)"]
        API["Daemon API<br/>HTTP + SSE"]
        ORCH["Orchestrator<br/>lifecycle state machine"]
        AGILE["Agile engine<br/>sprints, ceremonies"]
        SCHED["Scheduler<br/>task DAG, leases"]
        GITC["Git coordinator<br/>worktrees, merge queue"]
        CKPT["Checkpoint manager"]
        ENV["Environment manager"]
        SUP["Supervisor"]
        STORE[("control.sqlite<br/>WAL")]
    end

    subgraph L3["3. Agent mesh"]
        BUS["A2A router"]
        W1["Worker: Scrum Master"]
        W2["Worker: Architect / Judge"]
        W3["Worker: Dev FE"]
        W4["Worker: Dev BE"]
        W5["Worker: QA"]
        W6["Worker: Verifier"]
    end

    subgraph L4["4. Worker harness (inside each worker)"]
        LOOP["Agent loop"]
        MW["Middleware chain"]
        TOOLS["Tools<br/>fs, shell, git, lsp, mcp"]
        SBX["Sandbox"]
        LLM["packages/llm"]
    end

    subgraph L5["5. Knowledge and resources"]
        PMEM[("Project memory<br/>.team-memory/")]
        AMEM[("Private memory<br/>~/.agileforge/.../agents/")]
        GRAPH["Graphify graph"]
        REPO[("Git repo + worktrees")]
        PROV["Model providers"]
    end

    TUI --> API
    CLI --> API
    API --> ORCH
    ORCH --> AGILE
    ORCH --> SCHED
    ORCH --> GITC
    ORCH --> CKPT
    ORCH --> ENV
    SUP --> ORCH
    ORCH --> STORE
    ORCH --> BUS
    BUS --> W1
    BUS --> W2
    BUS --> W3
    BUS --> W4
    BUS --> W5
    BUS --> W6
    W3 --> LOOP
    LOOP --> MW
    MW --> TOOLS
    TOOLS --> SBX
    LOOP --> LLM
    LLM --> PROV
    TOOLS --> REPO
    TOOLS --> PMEM
    TOOLS --> AMEM
    TOOLS --> GRAPH
```

**What each layer does**

| Layer | Job | Never does |
|---|---|---|
| Surface | Shows state, sends your commands and approvals | Holds state of its own (it can be closed at any time) |
| Control plane | Owns the project state machine, schedules work, merges, checkpoints | Calls an LLM directly. Deciding things is the daemon's job, thinking is the agents' job |
| Agent mesh | Routes A2A messages between agents and records them | Decides merges or state changes |
| Worker harness | Runs one agent: loop, tools, sandbox, memory access | Touches another agent's private memory or worktree |
| Knowledge | Code, memory, graphs, providers | — |

The control plane uses one LLM-backed helper for a few judgement calls (classifying ambiguous failures, scoring complexity text). It does this by spawning a short-lived *utility worker*, so it still goes through `packages/llm` and the daemon itself stays deterministic.

---

## 5. Process model

```mermaid
flowchart LR
    subgraph Host["Your machine"]
        D["agileforged<br/>(daemon, 1 process)"]
        T1["agileforge tui<br/>(client, 0..n)"]
        subgraph Workers["Worker processes (1 per agent)"]
            WA["worker: scrum-master"]
            WB["worker: dev-backend-01"]
            WC["worker: dev-frontend-01"]
            WD["worker: qa-01"]
        end
        DB[("~/.agileforge/projects/&lt;id&gt;/control.sqlite")]
        SVC["~/.agileforge/service.json<br/>(port + token)"]
    end

    T1 -- "HTTP + SSE<br/>bearer token" --> D
    D -- "spawn / supervise" --> Workers
    D <-- "A2A JSON-RPC<br/>127.0.0.1 or unix socket" --> Workers
    D --> DB
    D --> SVC
    T1 -. "discovers" .-> SVC
```

- **Daemon (`agileforged`).** It is long-running, starts on first use and survives TUI restarts. This pattern comes from OpenCode v2's shared background service. It writes its port and a random token to `~/.agileforge/service.json`, and clients discover it there.
- **TUI client.** It is stateless and can be killed at will. On reconnect it asks for events after its last-seen sequence number (§25.3).
- **Workers.** There is one OS process per agent, so a crash or memory leak in one agent cannot take down the others. Each worker hosts an A2A server and runs the harness loop. The daemon restarts crashed workers and replays their session from the last durable cursor.
- **Why processes and not threads.** Isolation, per-agent sandbox policy, and the ability to kill a stuck agent cleanly with `SIGTERM` then `SIGKILL`.

---

## 6. Repository layout and module rules

### 6.1 Monorepo layout

This is a Bun workspace. Every folder under `packages/` is a small library with one public entry point. `apps/` holds the runnable programs.

```text
agileforge/
├── apps/
│   ├── daemon/                 # agileforged: wires packages together, owns the process lifecycle
│   ├── tui/                    # terminal client (OpenTUI)
│   ├── worker/                 # one agent process: harness + A2A server
│   └── cli/                    # `agileforge new|open|resume|pause|restart|doctor`
│
├── packages/
│   ├── llm/                    # ★ EVERYTHING LLM: providers, models, routing, streaming, cost, embeddings (§7)
│   ├── kernel/                 # plugin registry + typed capability interfaces (fs, shell, sandbox, store)
│   ├── harness/                # agent loop, middleware chain, context/compaction, session ledger
│   ├── tools/                  # tool implementations: fs, edit strategies, shell, git, lsp, search, mcp-client
│   ├── sandbox/                # sandbox adapters: srt (Anthropic sandbox-runtime), docker, none
│   ├── policy/                 # permission rules (allow/ask/deny), approvals, secret redaction
│   ├── agents/                 # role profiles, skills loader, mode system, prompt composer
│   ├── a2a/                    # A2A server/client wrappers, agent cards, task store adapter
│   ├── orchestrator/           # project lifecycle state machine, phase runners
│   ├── agile/                  # backlog, sprint planner, ceremonies (kickoff, standup, review, retro)
│   ├── scheduler/              # task DAG, ready-queue, leases, concurrency caps
│   ├── contracts/              # commitment ledger: proposal, agreement, verification of API/schema/type contracts
│   ├── gitops/                 # worktrees, branches, merge queue, merge-tree probes, shadow refs
│   ├── qa/                     # test runners, QA gate, RTM (requirements traceability matrix), verifier logic
│   ├── memory/                 # project + private memory, promotion, retrieval (FTS5 + vectors), vault linter
│   ├── ingest/                 # repo normaliser, graphify bridge, dataset profiler, doc indexer
│   ├── env/                    # environment scan, installers, degraded modes
│   ├── checkpoints/            # create / list / restore / fork; crash reconciliation
│   ├── store/                  # SQLite access layer, migrations, typed repositories
│   ├── events/                 # event types, append-only log, SSE fan-out, outbox
│   ├── docs/                   # PRD / TA / DESIGN generation pipeline, mermaid validation, doc versions
│   ├── telemetry/              # usage, cost roll-ups, traces
│   └── shared/                 # tiny utils only: ids, time, result type, errors. No business logic.
│
├── profiles/                   # agent role profiles (markdown + frontmatter)
├── skills/                     # SKILL.md folders mounted onto agents
├── prompts/                    # prompt fragments (identity, role, mode, ceremony templates)
├── vendor/                     # copied third-party code, untouched-as-possible, with licences
│   ├── pi/  oh-my-pi/  opencode/  deepseek-harness/  dsh-superagent/  deepagents/  sandbox-runtime/
│   └── PROVENANCE.md
├── migrations/                 # SQL migrations for control.sqlite
├── evals/                      # golden projects + scoring harness for AgileForge itself
├── .dependency-cruiser.cjs     # module boundary rules (§6.4)
├── biome.json                  # formatter + linter
├── tsconfig.base.json
└── package.json                # bun workspaces
```

### 6.2 Inside every package

Every package follows the same skeleton, so you always know where to look:

```text
packages/<name>/
├── README.md          # 10–30 lines: what it does, its public API, what it depends on
├── package.json       # name: @agileforge/<name>
├── src/
│   ├── index.ts       # the ONLY file other packages may import
│   ├── types.ts       # public types
│   ├── <feature>.ts   # one concern per file, ideally < 300 lines
│   └── internal/      # private helpers (not exported)
└── test/
    └── <feature>.test.ts
```

### 6.3 Dependency direction

Arrows mean "may import". Anything not drawn is forbidden.

```mermaid
flowchart TD
    shared["shared"]
    llm["llm ★"]
    kernel["kernel"]
    store["store"]
    events["events"]
    policy["policy"]
    sandbox["sandbox"]
    tools["tools"]
    harness["harness"]
    agents["agents"]
    memory["memory"]
    a2a["a2a"]
    gitops["gitops"]
    ingest["ingest"]
    contracts["contracts"]
    scheduler["scheduler"]
    qa["qa"]
    docs["docs"]
    agile["agile"]
    checkpoints["checkpoints"]
    env["env"]
    telemetry["telemetry"]
    orchestrator["orchestrator"]
    worker["apps/worker"]
    daemon["apps/daemon"]
    tui["apps/tui"]

    llm --> shared
    kernel --> shared
    store --> shared
    events --> store
    policy --> kernel
    sandbox --> kernel
    tools --> kernel
    tools --> policy
    tools --> sandbox
    memory --> store
    memory --> llm
    harness --> llm
    harness --> tools
    harness --> events
    agents --> harness
    agents --> memory
    a2a --> events
    gitops --> kernel
    ingest --> memory
    ingest --> gitops
    contracts --> store
    scheduler --> contracts
    qa --> gitops
    docs --> store
    agile --> scheduler
    agile --> docs
    checkpoints --> gitops
    checkpoints --> store
    env --> policy
    telemetry --> events
    orchestrator --> agile
    orchestrator --> qa
    orchestrator --> checkpoints
    orchestrator --> env
    orchestrator --> ingest
    orchestrator --> a2a
    orchestrator --> telemetry
    worker --> agents
    worker --> a2a
    daemon --> orchestrator
    tui --> events
```

Notes:
- `apps/tui` depends only on the **types** in `events` and the daemon's HTTP API. It never imports orchestrator code. That keeps the client thin and replaceable.
- `memory → llm` exists only for embeddings and summarisation. Both are LLM work, so they go through `llm`.

### 6.4 Enforcing the rules

Use [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) in CI. The two most important rules:

```js
// .dependency-cruiser.cjs
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "llm-sdks-only-in-llm",
      comment: "Only packages/llm may import model provider SDKs.",
      severity: "error",
      from: { pathNot: "^(packages/llm|vendor/pi)/" },
      to: {
        path: "node_modules/(@anthropic-ai/sdk|openai|@google/genai|ollama|@earendil-works/pi-ai)/",
      },
    },
    {
      name: "only-import-package-front-doors",
      comment: "Import other packages via their index.ts, never deep paths.",
      severity: "error",
      from: { path: "^packages/([^/]+)/" },
      to: {
        path: "^packages/([^/]+)/src/(?!index\\.ts$)",
        pathNot: "^packages/$1/",
      },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
  ],
  options: { tsConfig: { fileName: "tsconfig.base.json" }, doNotFollow: { path: "node_modules" } },
};
```

Add a second guard: a tiny test in `packages/llm/test/boundary.test.ts` that greps the repo for `fetch(` calls to known provider hostnames outside `packages/llm`, and fails if it finds any.

---
## 7. The `llm/` package

**The rule:** if code sends tokens to a model or gets tokens back (chat, tool calls, structured output, embeddings, token counting, pricing), it lives in `packages/llm`. Everything else asks `llm` through one small interface. This gives you one place to add a provider, one place to fix streaming bugs, one place to see cost, and one fake provider for tests.

### 7.1 Folder structure

```text
packages/llm/
├── README.md
├── src/
│   ├── index.ts                  # public API: createLLM(), types, errors
│   ├── types.ts                  # Message, ContentPart, ToolSpec, StreamEvent, Usage, ModelRef
│   ├── client.ts                 # LLMClient: stream(), complete(), structured(), embed()
│   │
│   ├── providers/                # one file per provider, all implementing Provider
│   │   ├── provider.ts           # the Provider interface
│   │   ├── anthropic.ts
│   │   ├── openai.ts             # OpenAI Responses / Chat Completions
│   │   ├── openai-compatible.ts  # DeepSeek, Together, Groq, vLLM, LM Studio, llama.cpp server
│   │   ├── google.ts             # Gemini
│   │   ├── openrouter.ts
│   │   ├── ollama.ts
│   │   └── fake.ts               # deterministic replay provider for tests
│   │
│   ├── models/
│   │   ├── catalog.ts            # known models: context window, prices, capabilities
│   │   └── catalog.user.ts       # loads ~/.agileforge/models.json overrides
│   │
│   ├── routing/
│   │   ├── profiles.ts           # named profiles: dev, architect, judge, advisor, cheap, utility, embed
│   │   ├── router.ts             # profile → concrete model, with fallback chain + budget guard
│   │   └── handoff.ts            # convert a transcript when switching provider mid-session
│   │
│   ├── stream/
│   │   ├── normalize.ts          # provider chunks → StreamEvent (one shape for everyone)
│   │   └── accumulate.ts         # StreamEvent[] → final assistant message
│   │
│   ├── tools/
│   │   └── schema.ts             # ToolSpec (zod) → provider tool formats; tool-call arg repair
│   │
│   ├── structured/
│   │   └── structured.ts         # zod schema → JSON output, validate, one repair retry
│   │
│   ├── caching/
│   │   └── prompt-cache.ts       # cache breakpoints (Anthropic), stable-prefix ordering
│   │
│   ├── usage/
│   │   ├── tokens.ts             # token estimates before sending
│   │   └── cost.ts               # usage → USD using catalog prices
│   │
│   ├── reliability/
│   │   ├── retry.ts              # backoff on 429/5xx/overloaded, honour retry-after
│   │   ├── limiter.ts            # per-provider concurrency + requests-per-minute
│   │   └── circuit.ts            # open the circuit after repeated failures → router falls back
│   │
│   ├── embeddings/
│   │   └── embed.ts              # remote embeddings or local ONNX (bge-small / nomic-embed)
│   │
│   └── auth/
│       └── keys.ts               # read keys from env / OS keychain / ~/.agileforge/keys.json (0600). Never logged.
└── test/
    ├── normalize.test.ts
    ├── router.test.ts
    └── boundary.test.ts          # fails if provider calls appear outside packages/llm
```

### 7.2 Public API (what everyone else sees)

```ts
// packages/llm/src/types.ts
import type { z } from "zod";

export type Role = "system" | "user" | "assistant" | "tool";

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; dataBase64: string }
  | { type: "tool_call"; id: string; name: string; args: unknown }
  | { type: "tool_result"; callId: string; content: string; isError?: boolean };

export interface Message {
  role: Role;
  content: ContentPart[];
  /** Marks a stable prefix boundary for prompt caching. */
  cacheBreakpoint?: boolean;
}

export interface ToolSpec<A extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  args: A;
}

/** Named intent, resolved to a concrete model by the router. */
export type Profile = "dev" | "architect" | "judge" | "advisor" | "cheap" | "utility";

export interface ModelRef {
  provider: string; // "anthropic" | "openai" | "google" | "openrouter" | "ollama" | ...
  model: string;
}

export interface Usage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export type StreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "tool_call_start"; id: string; name: string }
  | { type: "tool_call_delta"; id: string; argsJsonDelta: string }
  | { type: "tool_call_end"; id: string; args: unknown }
  | { type: "usage"; usage: Usage }
  | { type: "done"; stopReason: "end" | "tool_use" | "max_tokens" | "aborted"; model: ModelRef }
  | { type: "error"; error: LLMError };

export interface LLMError {
  kind: "rate_limited" | "overloaded" | "auth" | "context_overflow" | "bad_request" | "network" | "unknown";
  message: string;
  retryable: boolean;
  provider: string;
}

export interface ChatRequest {
  /** Either a profile (preferred) or an explicit model. */
  profile?: Profile;
  model?: ModelRef;
  messages: Message[];
  tools?: ToolSpec[];
  maxOutputTokens?: number;
  temperature?: number;
  reasoning?: "off" | "low" | "medium" | "high";
  signal?: AbortSignal;
  /** Who is asking, for cost attribution and budgets. */
  attribution: { projectId: string; agentId: string; taskId?: string; purpose: string };
}
```

```ts
// packages/llm/src/client.ts (signatures)
import type { z } from "zod";
import type { ChatRequest, StreamEvent, Message, Usage, ModelRef } from "./types";

export interface LLMClient {
  /** Streaming chat with tools. The harness loop uses this. */
  stream(req: ChatRequest): AsyncIterable<StreamEvent>;

  /** Non-streaming convenience: returns the final assistant message. */
  complete(req: ChatRequest): Promise<{ message: Message; usage: Usage; model: ModelRef }>;

  /** Ask for JSON that matches a zod schema; validates and retries once with the error. */
  structured<S extends z.ZodTypeAny>(
    req: Omit<ChatRequest, "tools">,
    schema: S,
  ): Promise<{ value: z.infer<S>; usage: Usage; model: ModelRef }>;

  /** Embeddings for memory retrieval. */
  embed(texts: string[], opts?: { profile?: "embed" }): Promise<number[][]>;

  /** Rough token count for context budgeting, before sending. */
  countTokens(messages: Message[], model: ModelRef): number;
}
```

```ts
// packages/llm/src/providers/provider.ts
import type { ChatRequest, StreamEvent, ModelRef } from "../types";

export interface Provider {
  readonly id: string;
  /** True if this provider can serve the model (used by the router). */
  supports(model: ModelRef): boolean;
  /** Raw provider stream, already normalised to StreamEvent. */
  stream(req: ChatRequest & { model: ModelRef }): AsyncIterable<StreamEvent>;
  embed?(texts: string[], model: ModelRef): Promise<number[][]>;
}
```

### 7.3 Profiles and routing

Agents never name a model in code. They ask for a **profile**, and you map profiles to models in config:

```yaml
# ~/.agileforge/llm.yaml  (per-project override: <repo>/.agileforge/llm.yaml)
profiles:
  dev:
    primary:   { provider: anthropic,  model: claude-sonnet-4-5 }
    fallbacks: [ { provider: openrouter, model: deepseek/deepseek-chat }, { provider: ollama, model: qwen2.5-coder:32b } ]
  architect:
    primary:   { provider: anthropic,  model: claude-opus-4-1 }
  judge:
    primary:   { provider: openai,     model: gpt-5 }      # different family than debaters, to reduce shared blind spots
  advisor:
    primary:   { provider: anthropic,  model: claude-opus-4-1 }
    reasoning: high
  cheap:
    primary:   { provider: google,     model: gemini-2.5-flash }
  utility:
    primary:   { provider: google,     model: gemini-2.5-flash }
  embed:
    primary:   { provider: local,      model: bge-small-en-v1.5 }

budgets:
  project_usd: 40
  per_sprint_usd: 10
  advisor_calls_per_sprint: 6
```

The model names above are examples. Put whatever you have keys for.

```mermaid
flowchart TD
    A["Request with profile = dev"] --> B["Router: resolve profile"]
    B --> C{"Budget left?"}
    C -- "no" --> X["Raise budget_limit approval<br/>(task pauses)"]
    C -- "yes" --> D{"Primary circuit open?"}
    D -- "no" --> E["Call primary provider"]
    D -- "yes" --> F["Next fallback"]
    E --> G{"Error?"}
    G -- "retryable" --> H["Retry with backoff<br/>(max 3)"]
    H --> G
    G -- "still failing" --> I["Open circuit for primary"]
    I --> F
    F --> J{"Fallback exists?"}
    J -- "yes" --> K["Handoff transcript<br/>to new provider format"]
    K --> E
    J -- "no" --> Y["Return error to harness<br/>(classified as llm_unavailable)"]
    G -- "ok" --> Z["Stream events + usage<br/>to caller and telemetry"]
```

### 7.4 What to copy into `llm/`

| Source | Feature to copy | Where it goes |
|---|---|---|
| **Pi** (`pi-ai`) | Unified multi-provider streaming API, provider adapters, model catalog with pricing/capabilities, cross-provider transcript handoff, cost tracking | `providers/*`, `stream/*`, `models/catalog.ts`, `routing/handoff.ts`, `usage/cost.ts` |
| **Oh-My-Pi** | Role-based model routing (different models for different jobs), advisor model wiring | `routing/profiles.ts`, `routing/router.ts` |
| **OpenCode v2** | Provider config and credential loading patterns, keeping keys local | `auth/keys.ts` |
| **DeepSeek Harness** | "Model adapter is a plugin" so a new provider is one file registered at startup | `providers/provider.ts` + registration in `index.ts` |
| **DeepAgents** | Prompt-caching middleware placement (cache-stable prefix first, volatile memory last) | `caching/prompt-cache.ts` |

The easiest start is to vendor `pi-ai` into `vendor/pi/` and write `packages/llm/src/providers/*` as thin wrappers over it. Your public interface stays yours, so you can replace pieces of `pi-ai` one by one later.

---

## 8. Harness reuse map: what to copy from where

This section lists **features** to take from each project. You'll find the files yourself. Copy decisions:

- **Copy.** Bring the code into `vendor/<source>/` and wrap it.
- **Adapt.** Copy, then change it substantially to fit your interfaces.
- **Pattern.** Re-implement the idea yourself (licence forbids copying, or the code is too entangled).
- **Skip (v1).** Not worth it for the first version.

### 8.1 Licence check first

| Project | Licence | Can you copy code? | Obligation |
|---|---|---|---|
| Pi (`earendil-works/pi`) | MIT | Yes | Keep copyright + licence text |
| Oh-My-Pi (`can1357/oh-my-pi`) | MIT | Yes | Keep copyright + licence text |
| OpenCode (`anomalyco/opencode`) | MIT | Yes | Keep copyright + licence text |
| DeepSeek Harness (`deepseek-ai/deepseek-harness`) | MIT | Yes | Keep copyright + licence text |
| dsh-superagent (DeepSeek research prototype) | Check repo `LICENSE` before copying | Probably (verify) | — |
| DeepAgents JS (`langchain-ai/deepagentsjs`) | MIT | Yes | Keep copyright + licence text |
| Anthropic `sandbox-runtime` | Apache-2.0 | Yes | Keep licence + NOTICE, mark changed files |
| Claude Code / Claude Agent SDK | Proprietary terms | **No** | Ideas and public formats only (hooks, SKILL.md) |
| Graphify | Check repo `LICENSE` | Use as an external tool | — |

Put a `THIRD_PARTY_NOTICES.md` at the repo root and one `PROVENANCE.md` entry per copied unit:

```md
| Local path | Source repo | Commit | Source path | Licence | Changes |
|---|---|---|---|---|---|
| vendor/pi/ai/ | earendil-works/pi | <sha> | packages/ai/src | MIT | none |
| packages/harness/src/loop.ts | earendil-works/pi | <sha> | packages/agent/src/agent-loop.ts | MIT | added middleware hooks, removed TUI coupling |
```

### 8.2 Pi — the foundation

Pi is minimal and layered: a unified LLM API, an agent runtime, a TUI library and a coding-agent CLI. That makes it the best skeleton to build on.

| Feature | Decision | Target module | Why |
|---|---|---|---|
| `pi-ai` unified LLM API (providers, streaming, model catalog) | **Copy** | `packages/llm` (§7) | Saves weeks of provider edge cases |
| `pi-agent-core` agent loop with tool calling and state | **Adapt** | `packages/harness/src/loop.ts` | Add a middleware chain and durable ledger around it |
| Split tool result: text for the model, rich details for the UI | **Copy** | `packages/tools` result type | Diffs reach the TUI without costing tokens |
| Tree-structured JSONL sessions with branching | **Adapt** | `packages/harness/src/session/` | Gives checkpoint restarts and forks per agent for free |
| Steering vs follow-up message queues (interrupt now vs after this turn) | **Copy** | `packages/harness/src/queue.ts` | Lets the Scrum Master or you redirect an agent mid-task |
| MCP client support | **Adapt** | `packages/tools/src/mcp/` | Graphify, DuckDB and other tools speak MCP |
| Codemode (agent composes several tool calls in a sandboxed script) | **Skip (v1)** | — | Nice token saver, add after the basics work |
| Skills loading with progressive disclosure (name + summary first, full file on demand) | **Copy** | `packages/agents/src/skills.ts` | Keeps the startup prompt small |
| `AGENTS.md` / project-instructions loader | **Copy** | `packages/agents/src/instructions.ts` | Standard way repos give agents rules |
| `pi-tui` differential terminal renderer | **Option** | `apps/tui` | Lighter alternative to OpenTUI (§design) |
| Pi Durable (crash-resistant long-running agents) | **Pattern** | `packages/harness/src/ledger.ts` | Read it for the ordering rules (write → fsync → acknowledge) |
| Minimal default tool set (read, write, edit, bash) and a short system prompt | **Pattern** | `profiles/*` | Start lean, add tools per role |

### 8.3 Oh-My-Pi — the power tools

Oh-My-Pi is a Pi fork with an IDE-grade toolset: LSP, a debugger (DAP), hash-anchored edits, role-based model routing and subagents.

| Feature | Decision | Target module | Why |
|---|---|---|---|
| Hashline edits (edit by line anchors; reject stale anchors) | **Copy** | `packages/tools/src/edit/hashline.ts` | Stale-anchor rejection stops an agent from overwriting a file that changed under it |
| AST-aware edits | **Adapt (v2)** | `packages/tools/src/edit/ast.ts` | Safer structural refactors |
| LSP integration: diagnostics, go-to-definition, references, rename that updates imports | **Adapt** | `packages/tools/src/lsp/` | Agents check for type errors before committing, and renames don't break re-exports |
| DAP debugger tools (breakpoints, step, inspect) | **Skip (v1)** → v2 | `packages/tools/src/dap/` | Strong for the debugging mode, but a big surface |
| Role-based model routing | **Pattern** | `packages/llm/src/routing/` | Same idea as profiles (§7.3) |
| Advisor model (a second model watches and raises concerns) | **Adapt** | `packages/agents/src/advisor/` (calls `llm` profile `advisor`) | Basis for the advisor layer (§20) |
| Subagents and task splitting | **Pattern** | `packages/harness/src/subagent.ts` | Lets a developer spin up a short-lived researcher with an isolated context |
| Merge-conflict resolution helpers | **Adapt** | `packages/gitops/src/conflicts.ts` | Starting point for the integrator's conflict step |
| Rust native helpers (fast file walking, copy-on-write worktrees) | **Skip (v1)** | — | Adds a Rust toolchain to your build; revisit if indexing gets slow |
| Full built-in tool set | **Skip** | — | Large tool lists inflate every prompt. Mount tools per role instead |

### 8.4 OpenCode v2 — the daemon and the TUI

OpenCode 2.0 runs a shared background service that its terminal, web and desktop clients all connect to. That is exactly the daemon/TUI split you want.

| Feature | Decision | Target module | Why |
|---|---|---|---|
| Background server + thin clients, service discovery file (`service.json`) | **Adapt** | `apps/daemon`, `apps/tui/src/connect.ts` | Closing the TUI never stops a sprint |
| Server owns sessions, permissions and state; client only renders | **Pattern** | whole architecture | Same principle as P1 |
| Permission config: `allow` / `ask` / `deny` with wildcard patterns, per-agent overrides | **Copy** | `packages/policy/src/rules.ts` | Readable, proven rule format |
| Agents defined as markdown files with frontmatter (description, mode, permissions) | **Copy** | `profiles/*.md` + `packages/agents/src/profile-loader.ts` | Human-editable role definitions |
| Session compaction (summarise old turns, keep recent tokens) | **Adapt** | `packages/harness/src/context/compaction.ts` | Long sprints exceed context windows |
| SQLite-backed session storage | **Pattern** | `packages/store` | Same database approach |
| Worktree management API | **Adapt** | `packages/gitops/src/worktrees.ts` | One worktree per agent |
| OpenTUI (Zig core + SolidJS bindings) | **Copy / depend** | `apps/tui` | Production-grade TUI renderer used by OpenCode |
| TUI plugins with hot reload | **Skip (v1)** | — | Later, for custom panels |
| Event streaming from server to clients | **Adapt** | `packages/events/src/sse.ts` | Live tool calls and diffs in the TUI |

> **Note:** OpenCode's own docs say its permission system is **not** a security boundary. It is a UX feature. Use it for "should I ask the human?" decisions only, and use a real sandbox (§22) for safety.

### 8.5 DeepSeek Harness — the plugin kernel

DeepSeek Harness makes everything a swappable plugin: models, tools, skills, sessions, sandboxes, storage, loops, scheduling and the UI.

| Feature | Decision | Target module | Why |
|---|---|---|---|
| Plugin registry with zero privileged core (everything registered, nothing hard-wired) | **Adapt** | `packages/kernel/src/registry.ts` | This is what makes "highly modular" real, not aspirational |
| Capability interfaces: swapping the sandbox moves shell, PTY and LSP to that sandbox together | **Pattern** | `packages/kernel/src/capabilities.ts` | Tools ask the kernel for `fs`, `shell` and `sandbox` and never construct them |
| Separate logging of "what the model saw" vs "failed attempts" | **Pattern** | `packages/harness/src/ledger.ts` | Clean replay after crashes, honest transcripts |
| Presets (bundles of plugins for different modes) | **Adapt** | `profiles/presets/` | Role presets: developer, reviewer, QA, verifier |
| Subagents and plan mode | **Pattern** | `packages/harness` | Plan mode → developer writes a plan before editing on large tasks |
| Calling other coding agents as workers | **Skip (v1)** | — | Later: run an external CLI agent as a worker behind the same A2A card |

### 8.6 dsh-superagent — the work engine

dsh-superagent is DeepSeek's research prototype. It takes requests from GitHub, works on each one in its own session, and returns results as pull requests. Doc A credits it with the patterns below. **Verify each one in the source before copying.**

| Feature | Decision | Target module | Why |
|---|---|---|---|
| Request → isolated session → PR-style result | **Pattern** | `packages/scheduler` + `packages/gitops` | Same shape as task → worktree → merge request |
| Single SQLite transaction per state change + after-commit "outbox" of side effects | **Adapt** | `packages/events/src/outbox.ts` | Side effects (A2A sends, merges) never happen for state that rolled back |
| Mutually exclusive ticket stages with a precedence order | **Adapt** | `packages/scheduler/src/stages.ts` | One unambiguous status per task (see §16.6) |
| Auto-background long shell commands after a few seconds | **Adapt** | `packages/tools/src/shell.ts` | `npm install` or a dev server doesn't freeze an agent |
| A reserved concurrency slot for the human | **Pattern** | `packages/scheduler` | Your requests never wait behind four busy agents |
| Quiet-by-default notifications (only interrupt the human when needed) | **Pattern** | `apps/tui` attention queue | Avoids alert fatigue |

### 8.7 DeepAgents JS — memory routing and middleware

DeepAgents gives agents planning, filesystem tools, subagents, summarisation and prompt caching through a middleware architecture, and its `CompositeBackend` routes file operations to different storage by path prefix.

| Feature | Decision | Target module | Why |
|---|---|---|---|
| Middleware pipeline (each concern is one middleware: todos, filesystem, subagents, summarisation, caching) | **Pattern** | `packages/harness/src/middleware/` | Clean, ordered, testable; no LangGraph dependency |
| `CompositeBackend` path-prefix routing (`/project-memory/` vs `/private/` vs `/workspace/`) | **Adapt** | `packages/memory/src/router.ts` | One file API for the agent; physical separation underneath |
| Filesystem permission rules scoped to route prefixes | **Adapt** | `packages/policy` | Private memory is owner-only by construction |
| Human-in-the-loop interrupts per tool (`interrupt_on`) | **Pattern** | `packages/policy/src/approvals.ts` | Maps to `ask` rules + approval queue |
| Middleware ordering (cache-stable parts first, memory injection after caching) | **Pattern** | `packages/harness` | Keeps prompt caches warm |
| Patch dangling tool calls after an interruption | **Pattern** | `packages/harness/src/middleware/patch-tool-calls.ts` | Resumed sessions don't send invalid transcripts |
| LangGraph runtime | **Skip** | — | Heavy dependency; you only want the ideas |

### 8.8 Claude Code / Claude Agent SDK — patterns only

| Feature | Decision | Target module | Why |
|---|---|---|---|
| Lifecycle hooks (before/after tool use, before compaction, on stop) | **Pattern** | `packages/harness/src/hooks.ts` | Zero-token enforcement of leases, scope and memory rules |
| Ordered permission evaluation (deny rules → ask rules → mode → allow rules) | **Pattern** | `packages/policy/src/evaluate.ts` | Predictable outcomes |
| `SKILL.md` folder format (open Agent Skills format) | **Pattern / format** | `skills/` | Portable skills you can share with other harnesses |
| Subagent output scanning for injected instructions | **Pattern** | `packages/harness/src/middleware/sanitize.ts` | A subagent's text can't smuggle commands into its parent |
| **Anthropic `sandbox-runtime`** (OS-level filesystem and network restrictions) | **Copy** (Apache-2.0) | `packages/sandbox/src/srt.ts` | A real boundary, not a prompt |

### 8.9 Tools you call, not copy

| Tool | How it is used | Wrapper |
|---|---|---|
| **Graphify** | Builds the code knowledge graph locally with tree-sitter (no LLM for code), writes `graph.json`, `GRAPH_REPORT.md` and an optional Obsidian vault, and caches by file hash so re-runs only process changed files | `packages/ingest/src/graphify.ts` runs the CLI; queries go through its MCP server |
| **graphify-rs** | Rust rewrite; fallback if Python isn't available. Has an MCP server with tools such as `god_nodes`, `graph_stats` and `shortest_path` | same wrapper, chosen by `env` scan |
| **DuckDB** (`@duckdb/node-api`) | In-process dataset profiling (`DESCRIBE`, `SUMMARIZE`) for CSV, Parquet, JSON and Excel | `packages/ingest/src/datasets.ts` |
| **`@a2a-js/sdk`** | Official A2A server and client | `packages/a2a` |
| **`simple-git` or the git CLI** | Git operations (prefer the CLI via `execFile` for worktrees and `merge-tree`) | `packages/gitops` |

### 8.10 Copy order

```mermaid
flowchart LR
    S1["1. pi-ai → llm"] --> S2["2. pi-agent-core → harness loop"]
    S2 --> S3["3. OpenCode permission rules → policy"]
    S3 --> S4["4. sandbox-runtime → sandbox"]
    S4 --> S5["5. Oh-My-Pi hashline + LSP → tools"]
    S5 --> S6["6. DeepAgents composite routing → memory"]
    S6 --> S7["7. OpenCode daemon/client split → apps"]
    S7 --> S8["8. dsh-superagent outbox + stages → events, scheduler"]
    S8 --> S9["9. DeepSeek plugin registry → kernel (refactor)"]
```

The plugin kernel comes **last on purpose**. First get a working system with plain imports, then refactor the seams into the registry once you know where they are.

---

## 9. The worker harness

Every agent, whatever its role, runs the same worker program. Roles differ only in their **profile** (§10): prompt, tools, skills, model profile, sandbox policy.

### 9.1 Composition

```mermaid
flowchart TB
    IN["Inbound A2A message<br/>(task, meeting turn, contract)"] --> Q["Message queue<br/>steering / follow-up"]
    Q --> LOOP["Agent loop<br/>(adapted from pi-agent-core)"]

    subgraph MW["Middleware chain (in order)"]
        M1["1. patch-tool-calls"]
        M2["2. instructions + identity<br/>(cache-stable prefix)"]
        M3["3. skills index"]
        M4["4. prompt-cache breakpoints"]
        M5["5. memory injection<br/>(task-relevant, volatile)"]
        M6["6. compaction guard"]
        M7["7. sanitize subagent output"]
    end

    LOOP --> MW
    MW --> LLM["llm.stream(profile)"]
    LLM --> TC{"Tool call?"}
    TC -- "yes" --> PRE["Hook: beforeTool<br/>policy + lease + scope check"]
    PRE --> LEDGER1["Ledger: IN_FLIGHT<br/>(fsync)"]
    LEDGER1 --> EXEC["Execute tool<br/>in sandbox"]
    EXEC --> LEDGER2["Ledger: COMPLETED<br/>+ result + diff"]
    LEDGER2 --> POST["Hook: afterTool<br/>emit events, refresh graph if needed"]
    POST --> LOOP
    TC -- "no" --> OUT["Final answer → A2A artifact"]
```

### 9.2 The loop, step by step

1. Take the next message (steering messages jump the queue).
2. Build the prompt with the middleware chain.
3. Stream from `llm` and forward `text_delta` and tool-call events to the event log, which feeds the TUI.
4. For each tool call:
   1. `beforeTool` hook: policy decision (`allow` / `ask` / `deny`), lease check for writes, a scope check against the task's allowed paths, and a check that the tool is in this role's allow-list.
   2. If `ask`: raise an approval and pause this agent, not the others.
   3. Write `IN_FLIGHT` to the ledger and fsync **before** executing.
   4. Execute in the sandbox.
   5. Write `COMPLETED` with the result summary and diff.
   6. `afterTool` hook: emit `tool.completed` and `file.changed` events, and mark the memory index or graph stale for changed files.
5. Loop until the model stops calling tools, a budget limit hits, or the supervisor interrupts.

### 9.3 Tool set

Tools are registered per role, never all at once.

| Tool | Roles | Notes |
|---|---|---|
| `read`, `list`, `glob`, `grep` | all | `grep` outside leased paths returns a hint to query the graph first (§13.5) |
| `edit` (strategy chosen per model: `replace` / `hashline` / `patch`) | dev, qa (tests only) | Default `replace`. Switch per model only if your eval (§27) shows it helps |
| `write` | dev, docs roles | New files only inside leased globs |
| `shell` | dev, qa, devops | Auto-backgrounds after ~5 s, returns a handle; output is capped and spilled to a file |
| `git_status`, `git_diff`, `git_commit` | dev | No `push`, no `merge` (the daemon merges) |
| `lsp_diagnostics`, `lsp_definition`, `lsp_references`, `lsp_rename` | dev | Must show zero new diagnostics before commit |
| `graph_query`, `graph_neighbors`, `graph_path` | all | Graphify MCP |
| `memory_search`, `memory_read`, `memory_note` (private), `memory_propose` (project) | all | `memory_propose` creates a promotion request (§13.4) |
| `dataset_query` | dev (data), architect | DuckDB read-only SQL |
| `contract_propose`, `contract_accept`, `contract_check` | dev, architect | §16.4 |
| `ask_advisor` | dev, architect, qa | Budget-limited (§20) |
| `request_human` | all | Creates an approval of kind `custom_guidance` |
| `run_tests` | qa, verifier, dev | Structured results (pass/fail per test id) |

### 9.4 Durable ledger (crash safety)

Each worker appends to its own session file (a Pi-style JSONL tree), and the daemon mirrors tool executions into `tool_executions` (§23).

| State | Meaning | On recovery |
|---|---|---|
| `NOT_STARTED` | Recorded, not executed | Safe to run |
| `IN_FLIGHT` | Started, no result recorded | Becomes `OUTCOME_UNKNOWN` |
| `OUTCOME_UNKNOWN` | We crashed mid-tool | **Inspect, don't re-run blindly.** File tools: compare the file hash with the expected post-state. Shell tools: tell the agent "this may have run", and it checks before retrying |
| `COMPLETED` | Result stored | Replay result into the transcript |
| `DENIED` | Policy said no | Agent is told, picks another approach |

Ordering is always **append → fsync → acknowledge**. Never execute a side effect before its `IN_FLIGHT` record is on disk.

---

## 10. Agents: roles, profiles, skills and modes

### 10.1 Roles

| Role | Count | Job | Model profile | Writes code? |
|---|---|---|---|---|
| **Scrum Master** | 1 | Runs ceremonies, owns backlog and sprint plan, talks to you | `dev` or `cheap` | No |
| **Architect / Judge** | 1 (from medium complexity up) | Proposes architecture, judges debates, approves contracts | `architect` / `judge` | No (docs only) |
| **Developer** | 1–4 | Implements tasks with mounted skills (frontend, backend, DevOps, data...) | `dev` | Yes, in own worktree |
| **QA** | 1 | Writes or extends tests, gates every integrated state | `dev` | Tests only |
| **Verifier** | 1 (wakes at the end, and optionally at sprint review) | Checks the PRD against real behaviour | `judge` | No |
| **Integrator** | daemon service, not an LLM agent | Merges, runs merge-tree probes | — | — |
| **Advisor** | on demand | Consulted by others, stronger model (§20) | `advisor` | No |
| **Supervisor** | daemon service + optional `utility` calls | Detects loops, stalls, cost spikes (§20) | `utility` | No |

### 10.2 Profiles are markdown files

This copies the OpenCode format, where agents are markdown files with frontmatter:

```markdown
---
id: developer
description: Implements backlog tasks inside an isolated worktree.
model_profile: dev
edit_strategy: replace
tools: [read, list, glob, grep, edit, write, shell, git_status, git_diff, git_commit,
        lsp_diagnostics, lsp_definition, lsp_references, graph_query, memory_search,
        memory_note, memory_propose, contract_propose, contract_accept, contract_check,
        ask_advisor, request_human, run_tests]
permissions:
  shell:
    "*": ask
    "npm test*": allow
    "bun test*": allow
    "pytest*": allow
    "rm -rf *": deny
    "git push*": deny
  edit:
    "*": deny            # opened per task by leases
sandbox: srt
max_turns_per_task: 120
---

You are {{agent.display_name}}, a developer on the AgileForge team for {{project.name}}.
...
```

### 10.3 Skills

- Stored as `skills/<name>/SKILL.md` (Agent Skills format), pinned per project in `.agileforge/skills.lock` with a git SHA.
- Frontmatter includes `name`, `description`, `stack_tags`, `required_tools`.
- Only the name and a one-line summary go into the startup prompt. The full file loads when the agent calls `skill_load(name)` (progressive disclosure, as in Pi).
- The Scrum Master picks skills by matching project tags (from ingestion, §12) against `stack_tags`.

Starter skill set: `frontend-react`, `frontend-nextjs`, `backend-fastapi`, `backend-node-hono`, `db-postgres-migrations`, `db-sqlite`, `devops-docker-compose`, `devops-github-actions`, `data-duckdb`, `ml-pytorch-training`, `testing-pytest`, `testing-playwright`, `docs-mermaid`.

### 10.4 Identity and modes (from Doc B)

An agent's **identity** (id, name, role, private memory, session tree, worktree) never changes during the project. Its **mode** changes with the work:

| Mode | When | Prompt fragment |
|---|---|---|
| `meeting` | Kickoff, standup, review, retro | `prompts/modes/meeting.md` |
| `planning` | Breaking a task into steps | `prompts/modes/planning.md` |
| `development` | Default while implementing | `prompts/modes/development.md` |
| `debugging` | Tests fail repeatedly, runtime errors | `prompts/modes/debugging.md` |
| `tool_failure` | A tool call failed for environment reasons | `prompts/modes/tool-failure.md` |
| `review` | Reviewing a peer's diff or contract | `prompts/modes/review.md` |
| `integration` | Fixing a merge conflict or a QA regression | `prompts/modes/integration.md` |

The prompt is composed as:

```text
[identity] + [role profile body] + [project instructions] + [skills index]   ← cache-stable prefix
+ [mode fragment] + [task context] + [relevant memory] + [recent events]      ← volatile suffix
```

A mode change is an event (`agent.mode_changed`) and does **not** start a new session. The session tree continues, so the agent keeps everything it knew.

---
## 11. Project lifecycle

The orchestrator is a plain state machine. Each arrow is a transaction in `control.sqlite`, and each 📍 is a checkpoint.

```mermaid
stateDiagram-v2
    [*] --> Initializing
    Initializing --> Preflight: project created 📍
    Preflight --> Ingesting: env OK or degraded modes approved
    Preflight --> Preflight: install / skip decisions
    Ingesting --> TeamForming: graph + memory ready 📍
    TeamForming --> Kickoff: roster approved
    Kickoff --> DocsDraft: judge decision 📍
    DocsDraft --> SMEReview: PRD + TA + DESIGN generated
    SMEReview --> DocsDraft: changes requested
    SMEReview --> SprintPlanning: SME approves 📍
    SprintPlanning --> SprintActive: plan approved 📍
    SprintActive --> SprintActive: standup 📍 / task merged + QA pass 📍
    SprintActive --> SprintReview: sprint tasks done or timebox hit
    SprintReview --> Retro: review written 📍
    Retro --> SprintPlanning: backlog not empty 📍
    Retro --> Verifying: backlog empty
    Verifying --> SprintPlanning: gaps found (new backlog items)
    Verifying --> Completed: verifier passes 📍
    Completed --> [*]

    state "Any state" as Any
    Any --> Paused: pause
    Paused --> Any: resume
```

Each phase has a **runner** in `packages/orchestrator/src/phases/<phase>.ts` with the same shape:

```ts
export interface PhaseRunner {
  phase: ProjectPhase;
  /** Start or resume the phase. Must be idempotent: it is called again after a crash. */
  run(ctx: PhaseContext): Promise<PhaseOutcome>;
  /** Stop new work; let in-flight tool calls finish or time out. */
  pause(ctx: PhaseContext): Promise<void>;
}
```

---

## 12. Intake and ingestion

### 12.1 Inputs

| Input | Accepted forms | Handling |
|---|---|---|
| Problem statement | Text in the wizard, or a `.md` file | Stored as `project.problem_statement` and the first project-memory note |
| Code | GitHub URL, local folder, or empty (greenfield) | §12.2 |
| Documents | PDF, MD, DOCX, TXT, images, SQL DDL, OpenAPI specs | Copied to `.team-memory/sources/`, indexed (§12.4) |
| Datasets | CSV, Parquet, JSON, Excel, SQLite | Profiled with DuckDB (§12.3) |
| Constraints | Stack preferences, "must not touch X", budget | Written to `constraints.md` (always in context) |

### 12.2 Repository normalisation

```mermaid
flowchart TD
    A{"Source?"} -- "GitHub URL" --> B["git clone into<br/>~/.agileforge/projects/&lt;id&gt;/repo"]
    A -- "Local folder" --> C{"Has .git?"}
    A -- "Greenfield" --> D["git init + empty baseline commit"]
    C -- "yes" --> E["Use in place<br/>(or clone a working copy if you choose isolation)"]
    C -- "no" --> F["git init + 'chore: baseline import' commit"]
    B --> G["Create branch 'integrated' from default branch"]
    E --> G
    F --> G
    D --> G
    G --> H["Write .agileforge/ and .team-memory/ skeleton<br/>add .agileforge/worktrees to .git/info/exclude"]
```

For a local folder you choose between **in place** (agents work on your repo, with branches and worktrees only) and **isolated copy** (a clone under `~/.agileforge`). The default is isolated, because it is safer.

### 12.3 Datasets

For each dataset, `ingest/datasets.ts` runs `DESCRIBE` and `SUMMARIZE` in DuckDB and writes `.team-memory/datasets/<name>.md`: columns, types, row count, null percentages, min/max, approximate distinct counts and 5 sample rows. Agents then query the data with `dataset_query` (read-only SQL) instead of having raw rows pasted into prompts.

### 12.4 Code graph and documents

1. Run Graphify on the repo. Code is parsed locally with tree-sitter, and docs/PDFs/images get a semantic pass through `llm` profile `cheap`.
2. Store `graph.json` and `GRAPH_REPORT.md` under `.team-memory/graph/`.
3. Start the Graphify MCP server for agents to query.
4. Chunk the documents (headings → ~800-token chunks), then FTS-index and embed them into `project_memory.sqlite`.
5. Generate `.team-memory/index.md` (map of the vault) and `hot.md` (the 20 most important facts).
6. Emit `ingest.completed` and take a checkpoint (`post_ingestion`).

**Staleness:** after every merge into `integrated`, re-run Graphify on the changed files only (it caches by file hash) and update the index. Agents always see a graph that matches `integrated`.

---

## 13. Memory

### 13.1 Two layers

| | **Project memory** | **Agent-private memory** |
|---|---|---|
| Where | `<repo>/.team-memory/` (git-tracked) + `project_memory.sqlite` | `~/.agileforge/projects/<id>/agents/<agent-id>/` (outside the repo) |
| Contains | Graph, PRD/TA/DESIGN, decisions, contracts, sprint records, dataset profiles, verified facts | Working notes, hypotheses, debugging traces, bookmarks, private summaries, session tree |
| Read | Everyone | Owner only |
| Write | Through **promotion** only (§13.4), plus daemon-written records (meetings, merges) | Owner, freely |
| Survives checkpoint restore | Restored to checkpoint state (tracked in git) | Rewound to the checkpoint's session cursor |

### 13.2 One path API, two backends

This adapts DeepAgents' `CompositeBackend`. Agents see one virtual filesystem:

```text
/workspace/...        → the agent's git worktree
/project-memory/...   → .team-memory/ (read; writes become proposals)
/private/...          → the agent's private folder (read/write, owner only)
```

`packages/memory/src/router.ts` maps prefixes to backends. `packages/policy` rejects any cross-agent `/private/` access, and the sandbox mounts only the owner's private folder.

### 13.3 Vault layout

```text
.team-memory/
├── index.md            # map of the vault (≤ 80 lines, generated)
├── hot.md              # top facts, always in context (≤ 120 lines)
├── constraints.md      # hard rules from the SME (≤ 50 lines)
├── docs/               # PRD.md, TECHNICAL_APPROACH.md, DESIGN.md (+ versions/)
├── decisions/          # ADR-style, one file per decision
├── contracts/          # agreed API / schema / type contracts
├── sprints/            # sprint-01/plan.md, standups/, review.md, retro.md
├── datasets/           # profiles
├── graph/              # graph.json, GRAPH_REPORT.md
└── sources/            # SME-supplied documents
```

Every note has YAML frontmatter:

```yaml
---
id: dec-0007
type: decision
status: active            # active | superseded | quarantined
valid_from: 2026-11-21T10:12:00Z
valid_to: null
superseded_by: null
provenance: debate_judge  # sme_input | ast_extracted | debate_judge | qa_verified | external_web
links: ["[[PRD]]", "[[contract-orders-api]]"]
---
```

A zero-LLM **vault linter** runs after every write. It checks for dead `[[links]]`, notes the index doesn't reach, missing frontmatter and size caps on `hot.md`.

### 13.4 Promotion (private → project)

```mermaid
sequenceDiagram
    participant Dev as Developer agent
    participant Mem as Memory service
    participant SM as Scrum Master / Judge
    participant Vault as .team-memory

    Dev->>Mem: memory_propose(note, evidence)
    Mem->>Mem: dedupe + conflict check against active notes
    alt conflicts with an active note
        Mem->>SM: review request (both versions)
        SM-->>Mem: keep / supersede / reject
    else no conflict, evidence is code or test
        Mem->>Mem: auto-accept (provenance = qa_verified or ast_extracted)
    end
    Mem->>Vault: write note, set superseded_by on old one
    Mem-->>Dev: accepted / rejected + reason
```

Facts that come from outside sources (web pages, PDFs) enter as `quarantined` until code, a test or you confirm them. This stops one bad source from poisoning everyone.

### 13.5 Retrieval

Each agent turn gets a small memory pack. It is never the whole vault.

1. **Always:** `constraints.md`, `hot.md`, the task card, and the agreed contracts this task touches.
2. **Graph first:** before broad search, the agent queries the graph for the task's target symbols and their neighbours.
3. **Hybrid search:** FTS5 (exact names, error codes) and vector search (meaning) over project memory, merged with reciprocal-rank fusion, top 8 chunks.
4. **Private:** the agent's own recent notes on this task.

A token budget per section (for example 1.5k / 2k / 3k / 1k) is enforced by `packages/memory/src/pack.ts`.

---

## 14. Team sizing and skill selection

### 14.1 Complexity score

The score (0–10) is computed mostly from **measured** signals, not vibes:

| Signal | Weight | Source |
|---|---|---|
| Number of distinct layers needed (UI, API, DB, data/ML, infra) | 25% | Problem statement (via `utility` model, structured output) + repo scan |
| Codebase size (log of files and lines) | 20% | Ingestion |
| Coupling (share of graph edges crossing communities) | 20% | Graphify communities |
| Data/schema complexity (tables, datasets, migrations) | 15% | Ingestion |
| Integrations (external APIs, auth, payments) | 10% | Problem statement + docs |
| Infra scope (containers, CI, cloud) | 10% | Repo scan |

**High coupling lowers parallelism instead of adding developers.** Coupled code edited in parallel is where multi-agent teams fail most.

### 14.2 Roster

| Score | Developers | Governance | Max parallel tasks |
|---|---|---|---|
| 0–3 | 1 full-stack | SM + QA + Verifier | 1 (sequential) |
| 3–6 | 2 (for example FE + BE) | SM + Architect/Judge + QA + Verifier | 2 |
| 6–8.5 | 3 (for example FE + BE + Data/DevOps) | same | 3 |
| 8.5–10 | 4 | same | 3 (4 only for fully separate roots) |

You approve the roster on the Team screen and can change headcount or skills before kickoff.

### 14.3 Skill assignment

1. Ingestion produces `stack_tags` (for example `nextjs`, `fastapi`, `postgres`, `docker`).
2. The Scrum Master splits tags into **lanes** (frontend, backend, data, infra).
3. Each developer gets one primary lane plus at most two secondary skills.
4. Skills load lazily (§10.3).

---

## 15. Kickoff, debate and the three documents

### 15.1 Debate protocol

An unbounded debate burns tokens and never ends, so this one has fixed structure.

```mermaid
sequenceDiagram
    participant SM as Scrum Master (chair)
    participant AR as Architect
    participant D1 as Dev FE
    participant D2 as Dev BE
    participant J as Judge
    participant You as SME (you)

    SM->>AR: Round 0: brief (problem, memory pack, constraints)
    SM->>D1: Round 0: brief
    SM->>D2: Round 0: brief
    par Round 1: independent proposals (no peeking)
        AR-->>SM: proposal A
        D1-->>SM: proposal B
        D2-->>SM: proposal C
    end
    SM->>SM: cluster into open questions (max 7)
    loop Rounds 2..3 (max): critique per open question
        SM->>AR: question k + other proposals
        AR-->>SM: position + evidence
        SM->>D1: question k
        D1-->>SM: position + evidence
        SM->>D2: question k
        D2-->>SM: position + evidence
    end
    SM->>J: all positions, evidence, constraints
    J-->>SM: decision per question + rationale + dissent notes
    alt Judge confidence low on a question
        SM->>You: debate_deadlock approval (options A/B/custom)
        You-->>SM: pick
    end
    SM->>SM: write decisions/ notes 📍 checkpoint post_kickoff_debate
```

Rules:
- Round 1 proposals are written **independently**, so agents can't anchor on the first answer.
- Positions must cite evidence: a file or graph node, a dataset profile, a constraint, or a doc.
- The judge uses a **different model family** from the debaters where possible.
- At most 3 critique rounds. Unresolved questions go to you as a deadlock approval.
- Everything is stored as A2A messages under one `contextId` = `kickoff`, and shown live in the Meeting Room screen.

### 15.2 Document generation

After the decisions, three documents are written in sequence. Each one reads the previous ones, which keeps them consistent.

| Doc | Author | Must contain |
|---|---|---|
| `PRD.md` | Scrum Master + Architect | Problem, users, goals, **numbered requirements `REQ-001…` with acceptance criteria**, non-goals, success metrics |
| `TECHNICAL_APPROACH.md` | Architect | Architecture, components, **full database schema (DDL)**, APIs (OpenAPI excerpt), data flows, infra, risks, mapping `REQ → component` |
| `DESIGN.md` | Architect + FE dev | ER diagram, flowcharts, sequence diagrams, UI screens and states, mapping `REQ → screen` |

**Mermaid validation:** `packages/docs/src/mermaid.ts` extracts every ```` ```mermaid ```` block and parses it with the Mermaid parser (or renders it with `mmdc` if installed). Invalid blocks go back to the author with the parser error, up to 2 retries. A document with a broken diagram never reaches you.

**Consistency check:** a `utility` pass compares the three docs. Every `REQ-xxx` must appear in TA and DESIGN, every table in the ER diagram must exist in the DDL, and every API in DESIGN must exist in TA. Mismatches are fixed before review.

### 15.3 SME review loop

```mermaid
flowchart TD
    A["Docs generated (v1)"] --> B["Document Studio:<br/>read, comment, edit"]
    B --> C{"Your action"}
    C -- "Approve all" --> D["Lock versions, checkpoint sme_docs_approved"]
    C -- "Request changes<br/>(comments per section)" --> E["Authors revise only<br/>commented sections"]
    E --> F["Show diff v(n) → v(n+1)"]
    F --> B
    C -- "Edit myself" --> G["Open in $EDITOR or inline editor"]
    G --> H["Re-ingest edits:<br/>diff, re-run consistency check"]
    H --> I{"Edits create inconsistencies?"}
    I -- "yes" --> J["Agents propose fixes to other docs"] --> F
    I -- "no" --> B
```

Approved docs are copied to `.team-memory/docs/` and become read-only for agents. A later change needs a **change request** (a new mini-review).

---

## 16. Sprint engine

### 16.1 Backlog

The Scrum Master turns the PRD into epics, then stories, then tasks. Each task has:

```yaml
id: T-014
title: Orders API — create + list endpoints
req_ids: [REQ-004, REQ-005]
lane: backend
depends_on: [T-009]            # schema migration
contracts: [orders-api-v1]     # must be 'agreed' before start if consumers run in parallel
allowed_paths: ["api/src/orders/**", "api/test/orders/**"]
acceptance:
  - POST /orders returns 201 with the created order
  - GET /orders supports ?status= filter
estimate: M
```

### 16.2 Sprint planning

1. Pick tasks by priority until the sprint's capacity is reached (capacity = developers × task slots, learned from previous sprints).
2. Build the **task DAG** from `depends_on`.
3. Find tasks that *could* run in parallel. They are only scheduled together if their `allowed_paths` don't overlap and any shared contract is `agreed`.
4. Show you the plan (Sprint Board screen). You approve it, or edit and approve.

```mermaid
flowchart LR
    T9["T-009<br/>DB migration"] --> T14["T-014<br/>Orders API"]
    T9 --> T15["T-015<br/>Orders repo layer"]
    C1(["contract: orders-api-v1<br/>AGREED"]) -.-> T14
    C1 -.-> T16["T-016<br/>Orders UI"]
    T15 --> T14
    T12["T-012<br/>Auth UI"] --> T16
    T14 --> T18["T-018<br/>E2E checkout test"]
    T16 --> T18
```

Here T-014 (backend) and T-016 (frontend) run **in parallel** because they share an agreed contract and touch separate paths.

### 16.3 Sequential vs parallel execution

```mermaid
flowchart TD
    R["Task becomes ready<br/>(all deps merged)"] --> L{"Leases free for<br/>allowed_paths?"}
    L -- "no" --> W["Wait (stage: working_queued)"]
    L -- "yes" --> K{"Shares a contract with<br/>a running/parallel task?"}
    K -- "no" --> S["Start: acquire leases,<br/>create worktree from integrated HEAD"]
    K -- "yes" --> A{"Contract agreed?"}
    A -- "no" --> N["Contract negotiation<br/>(A2A, max 3 rounds, architect decides)"]
    N --> A
    A -- "yes" --> S
    S --> D["Developer works"]
    D --> M["Request merge"]
```

**Sequential tasks:** when a task depends on another, it starts from the *new* `integrated` HEAD after the dependency merged and passed QA. The worker runs `git worktree add` from that SHA, so it always builds on the latest stable state.

**Parallel tasks:** each one starts from the same `integrated` SHA in its own worktree. They talk through A2A while working:
- **Contract changes** must be re-agreed (`contract_propose` → consumers `contract_accept`).
- **Heads-ups** ("I renamed `OrderStatus.PAID` to `SETTLED`") go out as broadcast messages within the sprint context.
- Before requesting a merge, each one rebases onto the latest `integrated` if it moved.

### 16.4 Contracts (the commitment ledger)

A contract is a machine-checkable promise between agents.

| Type | Spec format | How it is checked |
|---|---|---|
| `api_contract` | OpenAPI 3.1 fragment | Generated server routes + a contract test (schemathesis-style or a simple request/response test) |
| `db_schema` | SQL DDL | Migration applied in a temp DB, then compare `information_schema` |
| `type_def` | TypeScript `.d.ts` / Pydantic model | Compile the consumer against it |
| `event_schema` | JSON Schema | Validate sample events |
| `file_scope` | Glob list | Lease system |

Lifecycle: `proposed → agreed → fulfilled (producer merged) → verified (consumer merged + contract test green)`, or `broken` if a check fails, which raises an integration task.

### 16.5 Leases

- Exclusive write leases on globs (`api/src/orders/**`) or line ranges for shared files (`schema.sql:40-95`).
- Held for the task's lifetime and expire after inactivity (default 30 min, renewed on activity).
- Checked in the `beforeTool` hook for every `edit`/`write`. Shell writes are confined by the sandbox's writable paths, which are set to the leased globs.
- A shared file outside your lease (for example a route registry) needs a **lease request** to the holder, or a small "integration" task created by the Scrum Master.

### 16.6 Task stages

Exactly one stage per task. When several could apply, the higher row wins (adapted from dsh-superagent):

| Precedence | Stage | Meaning |
|---|---|---|
| 1 | `needs_human_answer` | Blocked on your input |
| 2 | `needs_human_review` | Waiting for your review (only if you asked to review this task) |
| 3 | `blocked` | Dependency, lease, contract or environment blocker |
| 4 | `working` | An agent is on it |
| 5 | `working_queued` | Ready, waiting for a slot |
| 6 | `merging` | In merge queue |
| 7 | `qa_testing` | Merged to a candidate, QA running |
| 8 | `done` | Merged and QA passed |
| 9 | `canceled` | Dropped |

### 16.7 Ceremonies

| Ceremony | Trigger | Participants | Output | Checkpoint |
|---|---|---|---|---|
| Sprint planning | Sprint start | SM, Architect, Devs | `sprints/sprint-N/plan.md` | `sprint_start` |
| Standup | Every *k* merged tasks or every *t* minutes (config), plus on demand | SM + all active | `standups/standup-M.md`: done / doing / blockers per agent | `standup_complete` |
| Contract sync | When a parallel pair starts | Producer, consumers, Architect | `contracts/<name>.md` | — |
| Sprint review | All sprint tasks done or timebox hit | SM, Architect, QA, Verifier (optional), **you** | `review.md` + demo script/results | `sprint_review` |
| Retrospective | After review | All | `retro.md`: went well / went badly / changes for next sprint (fed into profiles/prompts as "team agreements") | `sprint_retro_complete` |
| Backlog grooming | After retro | SM, Architect | Updated backlog, re-estimated tasks | — |

Standups are short and structured. Each agent fills a small schema and the SM writes the summary, so it isn't a free chat. Agents with no change since the last standup send `no_update`.

---

## 17. Git workflow and integration

### 17.1 Branches and worktrees

```text
main / default branch        (untouched until you decide to merge AgileForge's work)
└── integrated               (latest stable, QA-passed state)
    ├── af/T-014-orders-api      → worktree .agileforge/worktrees/dev-backend-01
    ├── af/T-016-orders-ui       → worktree .agileforge/worktrees/dev-frontend-01
    └── af/qa/candidate-0042     (temporary candidate for QA)
refs/agileforge/checkpoints/<ckpt-id>   (shadow refs, invisible to normal branch lists)
```

### 17.2 Merge queue

The **integrator** (a daemon service, not an LLM) owns all merges into `integrated`. Merges happen one at a time.

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant GQ as Merge queue
    participant QA as QA agent
    participant INT as integrated branch

    Dev->>Dev: lint + typecheck + unit tests in worktree
    Dev->>GQ: request_merge(T-014, head SHA)
    GQ->>GQ: git merge-tree probe vs integrated HEAD (no checkout)
    alt conflicts
        GQ-->>Dev: conflict report (files, hunks)
        Dev->>Dev: rebase onto integrated, resolve (integration mode)
        Dev->>GQ: request_merge again
    else clean
        GQ->>GQ: create candidate branch = integrated + T-014
        GQ->>QA: test candidate (suite + task acceptance + contract tests)
        alt QA pass
            QA-->>GQ: pass + report
            GQ->>INT: fast-forward integrated to candidate
            GQ->>GQ: record stable SHA, refresh graph, release leases 📍
            GQ-->>Dev: merged
        else QA fail
            QA-->>GQ: fail + failing tests + logs
            GQ-->>Dev: reopen task with QA report (debugging mode)
        end
    end
```

Key points:
- **QA tests the candidate before `integrated` moves**, so `integrated` is always green. That is stronger than testing after merge.
- `git merge-tree --write-tree` detects conflicts without touching any working tree.
- After each merge the daemon notifies the parallel agents ("integrated moved to `abc123`, T-014 merged") so they can rebase early.

### 17.3 Commit conventions

`<type>(T-014): <summary>` plus trailers:

```text
feat(T-014): add create and list order endpoints

Agent: dev-backend-01
Task: T-014
Reqs: REQ-004, REQ-005
Contract: orders-api-v1
```

This makes `git log` the audit trail, and the RTM (§19) can be rebuilt from git alone.

---

## 18. Agent communication (A2A + event log)

### 18.1 Two channels, one truth

| Channel | Used for | Durable? |
|---|---|---|
| **A2A v1.0** (`@a2a-js/sdk`, JSON-RPC over loopback HTTP or a unix socket) | Agent ↔ agent and daemon ↔ agent: task dispatch, meeting turns, contract negotiation, questions | Yes: the daemon's A2A router records every message and artifact in `a2a_tasks` |
| **Event log** (`events` table + SSE) | Everything that happens: tool calls, diffs, state changes, approvals | Yes, append-only |

Agents never call each other directly. All A2A traffic goes **through the daemon's router**, which logs it, enforces who-may-talk-to-whom, and can pause delivery when the project is paused.

### 18.2 Mapping ceremonies onto A2A

| Interaction | A2A operation | `contextId` | Payload |
|---|---|---|---|
| Discover an agent's skills | `GET /.well-known/agent-card.json` | — | Agent card (role, skills, tags) |
| Assign a task | `SendStreamingMessage` | `sprint-N` | Task card (DataPart) |
| Meeting turn | `SendMessage` | `kickoff`, `standup-N-M`, `review-N`, `retro-N` | Prompt + memory pack refs |
| Contract negotiation | `SendMessage` (multi-turn, same `taskId`) | `sprint-N-contracts` | `ContractProposal` DataPart |
| Agent needs human input | Task state `INPUT_REQUIRED` | — | Becomes an approval in the TUI |
| Privileged action | Task state `AUTH_REQUIRED` | — | Becomes an approval |
| Revision after completion | New task with `referenceTaskIds` | same context | Keeps an audit chain |
| Reconnect after crash | `SubscribeToTask` | — | Replays current task state |

### 18.3 Message envelope (inside A2A DataParts)

```ts
export interface TeamMessage {
  kind: "task_assign" | "meeting_turn" | "contract_proposal" | "contract_reply"
      | "heads_up" | "question" | "answer" | "status";
  from: string;                 // agent id
  to: string | "broadcast";
  sprintId?: string;
  taskId?: string;
  body: string;                 // human-readable
  data?: Record<string, unknown>;
  evidence?: Array<{ kind: "file" | "graph_node" | "doc" | "test"; ref: string }>;
}
```

### 18.4 Who may talk to whom

| From \ To | SM | Architect | Dev | QA | Verifier | Advisor |
|---|---|---|---|---|---|---|
| SM | — | ✓ | ✓ | ✓ | ✓ | ✓ |
| Architect | ✓ | — | ✓ | ✓ | — | ✓ |
| Dev | ✓ | ✓ | ✓ (same sprint) | ✓ | — | ✓ (budgeted) |
| QA | ✓ | ✓ | ✓ | — | ✓ | ✓ |
| Verifier | ✓ | — | — | ✓ | — | — |

Limits: max 20 messages per agent per task (the supervisor flags chatty pairs), and messages over 2k tokens must be turned into an artifact (a file in project memory) and referenced instead.

---

## 19. QA and final verification

### 19.1 QA agent

- At sprint planning it writes **acceptance tests first** for each task's acceptance criteria (in a `qa/` lane with its own leases on test folders).
- It gates every merge candidate (§17.2): full suite, the new task's acceptance tests, and contract tests.
- It owns the **RTM** (requirements traceability matrix): `REQ → tasks → commits → tests → last result`.
- Flaky test policy: re-run a failure once. If it then passes, mark the test `flaky` and open a fix task. It never silently passes.

### 19.2 Verifier

Runs at the end, and optionally at each sprint review.

```mermaid
flowchart TD
    A["Load PRD (approved version)"] --> B["For each REQ-xxx"]
    B --> C["Collect evidence:<br/>RTM rows, tests, commits, screenshots/logs"]
    C --> D["Run the tests on final integrated SHA"]
    D --> E{"Test exists and passes?"}
    E -- "no test" --> F["Write a probe test<br/>or a manual check script"]
    F --> D
    E -- "fails" --> G["Mark NOT MET + reason"]
    E -- "passes" --> H["Judge: does the test actually<br/>cover the acceptance criteria?"]
    H -- "weak" --> F
    H -- "covers" --> I["Mark MET"]
    G --> J["Verification report"]
    I --> J
    J --> K{"All MET?"}
    K -- "yes" --> L["Project COMPLETED 📍"]
    K -- "no" --> M["Gaps → new backlog items → next sprint"]
```

The verifier **never** accepts "the developer said it's done". A requirement is only met by evidence that ran.

---

## 20. Advisor layer and supervisor

### 20.1 Advisor (from Doc B, scoped down)

- This is an on-demand consultation with the `advisor` profile (a stronger model, possibly another provider).
- **It advises only:** it receives a scoped evidence pack and returns structured advice. It has no tools that write.
- Triggers: a developer calls `ask_advisor`, the supervisor sees 3+ failed attempts on the same error, the architect is unsure in a debate, or you request it.
- Budget: per-sprint call limit and USD cap (§7.3). Repeat calls without new evidence are refused.

```ts
export interface AdvisorAdvice {
  diagnosis: string;
  rootCauseHypotheses: Array<{ hypothesis: string; evidence: string[]; confidence: "low" | "medium" | "high" }>;
  recommendedSteps: string[];
  risks: string[];
  validation: string[];   // how to know it worked
}
```

v1 has **one generic advisor** with a mode fragment per topic (debugging, architecture, security, performance). Doc B's 13 separate advisor types can come later if the data shows a need.

### 20.2 Supervisor

This is a daemon service, mostly rule-based, with an optional `utility` model for summaries.

| Detector | Rule (defaults) | Action |
|---|---|---|
| Loop | Same tool + same args 3× in 10 turns, or same error text 3× | Switch agent to `debugging` mode; next time, advisor; then escalate to you |
| Stall | No new tool call or message in 10 min while `working` | Ping the agent; then restart the worker from its last cursor |
| Token burn | Agent spend > 2× its median per task | Pause agent, raise a `budget_limit` approval |
| Chatter | > 20 messages between a pair on one task | Ask the Architect to decide; freeze their DMs |
| Scope creep | Edits rejected by leases 3× | Notify SM: maybe the task needs re-scoping |
| Drift | Diff touches files unrelated to the task's REQs (graph distance) | Flag in review |

---

## 21. Environment intelligence and approvals

### 21.1 Preflight scan

`packages/env` builds an environment report before anything runs. It checks the OS and architecture, shell, `git`, `node`/`bun`, `python`/`uv`, `docker`/`podman`, `gh`, package managers (`brew`, `apt`, `winget`, `npm`, `pip`), language servers, disk, RAM, network reachability to model providers, API keys present (names only), and the Graphify install.

Then it compares against what the project needs: from ingestion (stack tags), later from the TA document, and from each task as it's planned.

### 21.2 Missing dependency flow

```mermaid
flowchart TD
    A["Need detected<br/>(e.g. docker for T-021)"] --> B{"Installed + right version?"}
    B -- "yes" --> Z["Continue"]
    B -- "no" --> C["Find install recipes for this OS<br/>(brew / apt / winget / official script)"]
    C --> D["Approval card:<br/>command, why, what it changes, reversible?"]
    D --> E{"Your choice"}
    E -- "Install" --> F["Run in a visible terminal pane<br/>(stream output)"]
    F --> G{"Verify install"}
    G -- "ok" --> Z
    G -- "fail" --> H["Try next recipe (max 2)"]
    H --> D
    E -- "I'll install it myself" --> I["Wait; 'Re-check' button"]
    I --> B
    E -- "Skip" --> J["Degraded mode recorded<br/>(e.g. no_docker)"]
    J --> K["Re-plan affected tasks:<br/>run services natively, mark container tasks deferred"]
    K --> Z
    E -- "Custom instruction" --> L["Your text goes to the DevOps agent"]
    L --> B
```

### 21.3 Degraded modes

Degraded modes stop cascading failures. Each mode has a re-plan rule:

| Mode | Effect |
|---|---|
| `no_docker` | Use local Postgres/SQLite instead of containers; container/compose tasks move to a "deferred" list shown in the review |
| `no_network_install` | No package installs; agents must use available deps or vendor small ones |
| `no_gpu` | ML tasks use CPU and small data samples; full training deferred |
| `no_lsp:<lang>` | Fall back to compiler/linter output for diagnostics |
| `no_graphify` | Use a plain tree-sitter symbol index (fallback inside `ingest`) |
| `no_browser` | E2E UI tests become API-level tests; screenshots skipped |

Any task that can't proceed in the current degraded set is **blocked with a reason**, so the rest of the sprint continues.

### 21.4 Approval kinds

`env_install`, `env_skip_degrade`, `sme_doc_review`, `sprint_plan`, `privileged_shell`, `network_access`, `test_oracle_change` (an agent wants to change an existing test's expectation), `budget_limit`, `debate_deadlock`, `custom_guidance`, `merge_to_main` (end of project).

---

## 22. Security and sandboxing

Prompts are not security. These layers are:

1. **Sandbox (`packages/sandbox`).** The default adapter is Anthropic's `sandbox-runtime` (`srt`). Writable paths are the agent's worktree, its private memory and `/tmp`. Reads are allowed on the repo, project memory and toolchains, and denied on `~/.ssh`, `~/.aws`, keychains and other agents' private folders. Network access follows an allow-list (package registries, model providers via the daemon proxy). Other adapters: `docker` (stronger isolation), and `none` (explicit opt-in, shown in red in the TUI).
2. **Policy (`packages/policy`).** `allow` / `ask` / `deny` rules decide when to ask *you*. They are not the boundary.
3. **Secrets.** Keys live only in the daemon (`packages/llm/auth`). Workers call models through the daemon's local LLM proxy endpoint, so worker processes never hold API keys. Logs and events pass through a redactor for anything that looks like a key or token.
4. **Repo content is untrusted.** Instructions found inside repo files, docs or web pages are data. The sanitize middleware tags them, and the identity prompt says so.
5. **No pushes.** Agents can't `git push` or touch remotes. Merging into your default branch is a final approval (`merge_to_main`).

> **Note on the LLM proxy:** this keeps the "one LLM folder" rule intact. `apps/worker` imports `packages/llm` configured in **proxy mode** (it sends requests to the daemon), and the daemon runs `packages/llm` in **direct mode**. Same package, same interface, one place.

---

## 23. Persistence: the control database

`~/.agileforge/projects/<project-id>/control.sqlite`, opened with:

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

There is one writer (the daemon), and readers can be many (TUI via API, tooling). Below is the core schema, adapted from Doc A with additions for events, meetings, documents, advisor calls and degraded modes. Full migrations live in `migrations/`.

```sql
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  problem_statement TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('github_url','local_dir','greenfield')),
  source_uri TEXT,
  repo_path TEXT NOT NULL,
  workspace_mode TEXT NOT NULL DEFAULT 'isolated' CHECK (workspace_mode IN ('isolated','in_place')),
  phase TEXT NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  complexity_score REAL,
  degraded_modes_json TEXT NOT NULL DEFAULT '[]',
  active_checkpoint_id TEXT,
  timeline_id TEXT NOT NULL,            -- changes when you fork from a checkpoint
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('scrum_master','architect','developer','qa','verifier')),
  display_name TEXT NOT NULL,
  lane TEXT,                             -- frontend | backend | data | infra | null
  skills_json TEXT NOT NULL DEFAULT '[]',
  model_profile TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'development',
  status TEXT NOT NULL CHECK (status IN ('idle','working','waiting_input','paused','stopped','error')),
  a2a_endpoint TEXT,
  worktree_path TEXT,
  session_file TEXT NOT NULL,
  session_leaf_id TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_cached INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0
);

CREATE TABLE sprints (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  goal TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('planned','active','review','retro','completed')),
  base_integrated_sha TEXT NOT NULL,
  final_integrated_sha TEXT,
  started_at INTEGER,
  completed_at INTEGER,
  UNIQUE (project_id, number)
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sprint_id TEXT REFERENCES sprints(id),
  title TEXT NOT NULL,
  spec_yaml TEXT NOT NULL,               -- full task card (§16.1)
  lane TEXT,
  stage TEXT NOT NULL,                   -- §16.6
  assigned_agent_id TEXT REFERENCES agents(id),
  branch TEXT,
  merge_sha TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE task_deps (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on)
);

CREATE TABLE contracts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('api_contract','db_schema','type_def','event_schema','file_scope')),
  version INTEGER NOT NULL DEFAULT 1,
  owner_agent_id TEXT NOT NULL REFERENCES agents(id),
  consumer_agent_ids_json TEXT NOT NULL DEFAULT '[]',
  spec TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('proposed','agreed','fulfilled','verified','broken')),
  verified_sha TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE leases (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('exclusive_write','shared_read')),
  acquired_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  released_at INTEGER
);

CREATE TABLE meetings (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('kickoff','sprint_planning','standup','contract_sync','review','retro','grooming')),
  sprint_id TEXT REFERENCES sprints(id),
  a2a_context_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','decided','deadlocked','closed')),
  summary_doc_path TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('prd','technical_approach','design','sprint_plan','standup','review','retro','verification')),
  version INTEGER NOT NULL,
  path TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','in_review','changes_requested','approved','superseded')),
  content_sha256 TEXT NOT NULL,
  approved_at INTEGER,
  UNIQUE (project_id, kind, version)
);

CREATE TABLE a2a_tasks (
  task_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  context_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  receiver TEXT NOT NULL,
  state TEXT NOT NULL,
  messages_json TEXT NOT NULL DEFAULT '[]',
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  reference_task_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE tool_executions (
  call_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  task_id TEXT REFERENCES tasks(id),
  tool TEXT NOT NULL,
  args_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('NOT_STARTED','IN_FLIGHT','COMPLETED','OUTCOME_UNKNOWN','DENIED')),
  result_summary TEXT,
  diff TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_id TEXT REFERENCES agents(id),
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  payload_json TEXT NOT NULL,            -- command, diff, options, impact, reversible
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','skipped','answered')),
  response_json TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE TABLE advisor_calls (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  requester_agent_id TEXT NOT NULL REFERENCES agents(id),
  task_id TEXT REFERENCES tasks(id),
  topic TEXT NOT NULL,
  evidence_ref TEXT NOT NULL,
  advice_json TEXT,
  model TEXT NOT NULL,
  cost_usd REAL NOT NULL DEFAULT 0,
  outcome TEXT CHECK (outcome IN ('resolved','partially','not_resolved')),
  created_at INTEGER NOT NULL
);

CREATE TABLE checkpoints (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  timeline_id TEXT NOT NULL,
  parent_id TEXT REFERENCES checkpoints(id),
  kind TEXT NOT NULL,                    -- project_start | post_ingestion | post_kickoff_debate | sme_docs_approved | sprint_start | standup_complete | task_merged | sprint_review | sprint_retro_complete | pre_verification | completed | manual
  label TEXT NOT NULL,                   -- "Sprint 1 · Standup 1"
  event_seq INTEGER NOT NULL,            -- last event included
  integrated_sha TEXT NOT NULL,
  shadow_ref TEXT NOT NULL,              -- refs/agileforge/checkpoints/<id>
  memory_tree_oid TEXT NOT NULL,
  db_snapshot_path TEXT NOT NULL,
  agent_cursors_json TEXT NOT NULL,      -- { agentId: { sessionFile, leafId } }
  created_at INTEGER NOT NULL
);

CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  agent_id TEXT,
  task_id TEXT,
  payload_json TEXT NOT NULL
);
CREATE INDEX events_project_seq ON events (project_id, seq);

CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                    -- a2a_send | git_merge | graph_refresh | notify
  dedupe_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','in_flight','done','dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  last_error TEXT
);
```

```mermaid
erDiagram
    projects ||--o{ agents : has
    projects ||--o{ sprints : has
    projects ||--o{ tasks : has
    sprints ||--o{ tasks : contains
    tasks ||--o{ task_deps : "depends on"
    tasks ||--o{ leases : holds
    agents ||--o{ leases : owns
    agents ||--o{ contracts : "produces"
    projects ||--o{ meetings : holds
    projects ||--o{ documents : versions
    projects ||--o{ checkpoints : snapshots
    checkpoints ||--o{ checkpoints : "parent of"
    agents ||--o{ tool_executions : runs
    tasks ||--o{ tool_executions : "scoped to"
    projects ||--o{ approvals : raises
    agents ||--o{ advisor_calls : requests
    projects ||--o{ a2a_tasks : logs
    projects ||--o{ events : emits
```

**The outbox rule:** a state change and its side effects (send an A2A message, merge, refresh the graph) are written in one transaction. A separate loop then executes the outbox rows. If the process dies, the outbox resumes, and `dedupe_key` prevents doing anything twice.

---

## 24. Checkpoints, pause, resume and restart

### 24.1 What a checkpoint captures

| Part | How | Restore |
|---|---|---|
| Code | `integrated` SHA + every live worktree's state committed to a temporary index → tree → commit under `refs/agileforge/checkpoints/<id>` (no branch switching, no effect on your working state) | Reset worktrees to those trees |
| Project memory | Tree OID of `.team-memory/` | `git read-tree` / checkout of that tree |
| Control DB | `VACUUM INTO '<snapshots>/<id>.sqlite'` (consistent copy while live) | Swap in the snapshot, then mark the timeline |
| Agent sessions | Per agent: session file + leaf entry id | Set the leaf pointer; later entries stay in the file as a dead branch |
| Event cursor | `event_seq` | TUI replays up to it |

Creation script (run by `packages/checkpoints`, holding a repo lock):

```bash
TMP_INDEX="$(mktemp)"
GIT_INDEX_FILE="$TMP_INDEX" git read-tree HEAD
GIT_INDEX_FILE="$TMP_INDEX" git add -A
TREE_OID="$(GIT_INDEX_FILE="$TMP_INDEX" git write-tree)"
COMMIT_OID="$(git commit-tree "$TREE_OID" -p "$PARENT_OID" -m "ckpt:$CKPT_ID $LABEL")"
git update-ref "refs/agileforge/checkpoints/$CKPT_ID" "$COMMIT_OID"
rm -f "$TMP_INDEX"
```

(Run once per worktree, and for the `.team-memory` tree. Use `-p "$PARENT_OID"` only when a parent exists.)

### 24.2 Pause and resume

```mermaid
sequenceDiagram
    participant You
    participant D as Daemon
    participant W as Workers
    participant O as Outbox

    You->>D: pause
    D->>D: projects.paused = 1 (txn)
    D->>O: stop dispatching new A2A sends
    D->>W: steering message "pause after current tool call"
    W-->>D: paused (at a turn boundary)
    D->>D: checkpoint kind=manual "Paused"
    Note over D,W: Nothing new starts. In-flight shell commands finish or are killed after a timeout
    You->>D: resume
    D->>D: paused = 0
    D->>W: steering message "continue"
    D->>O: resume dispatch
```

### 24.3 Restart from a checkpoint (always a fork)

```mermaid
flowchart TD
    A["Pick checkpoint in Timeline screen<br/>(e.g. 'Sprint 1 · Standup 1')"] --> B["Preview: what will be discarded<br/>(tasks, merges, docs after it)"]
    B --> C{"Confirm"}
    C -- "yes" --> D["Pause project, stop workers"]
    D --> E["Create new timeline_id<br/>(old timeline stays browsable)"]
    E --> F["Restore DB snapshot, worktrees, memory tree"]
    F --> G["Set agent session leaves to checkpoint cursors"]
    G --> H["Re-run env preflight (machine may have changed)"]
    H --> I["Resume phase runner at checkpoint's phase"]
```

Checkpoint kinds (each one is a restart point you can pick): project start, after ingestion, after kickoff debate, docs approved, sprint *N* start, sprint *N* standup *M*, each merged task, sprint review, retro, pre-verification, completed, and manual.

### 24.4 Crash recovery (daemon restart)

1. Open the DB. Read projects where the phase isn't completed.
2. Mark every `tool_executions.state = 'IN_FLIGHT'` as `OUTCOME_UNKNOWN`.
3. Reconcile git: list worktrees, compare with the `agents` rows, and repair missing ones from branch heads.
4. Release expired leases.
5. Resume the outbox.
6. Show the project as **Recovery required** in the launcher, with a summary ("2 tool calls with unknown outcome, 1 worktree repaired"). You choose **Resume** or **Restart from checkpoint**.

---

## 25. Observability

### 25.1 Event types

```text
project.*      created | phase_changed | paused | resumed | forked | completed
agent.*        spawned | status_changed | mode_changed | message | thinking_summary | crashed | restarted
llm.*          request | stream_delta (sampled for TUI) | usage | fallback | error
tool.*         started | output (chunked) | completed | denied | outcome_unknown
file.*         changed { path, diff, agent, task }
git.*          commit | merge_requested | conflict | merged | rebased | worktree_created
meeting.*      started | turn | decision | deadlock | ended
contract.*     proposed | agreed | broken | verified
qa.*           run_started | test_result | run_completed
approval.*     requested | resolved
checkpoint.*   created | restored
env.*          scan_completed | missing | installed | degraded
supervisor.*   alert
cost.*         budget_warning | budget_exceeded
```

### 25.2 Diffs in the TUI

Every `edit`/`write` tool result carries:
- `content` for the model: a short confirmation, not the diff, to save tokens.
- `details.unifiedDiff` for the UI: a full unified diff with `+++`/`---` and hunks, shown live in the Agent Detail and Diff screens.

### 25.3 Reconnect

The TUI keeps its last `seq`. On reconnect it calls `GET /events?after=<seq>` and then subscribes to SSE. If the gap is huge (> 50k events), it loads a state snapshot (`GET /projects/:id/state`) and streams only new events.

### 25.4 Telemetry

Cost and tokens are rolled up per agent, task, sprint, profile and provider. OpenTelemetry export is optional (spans for phase → task → agent turn → LLM call / tool call).

---

## 26. Daemon API (what the TUI talks to)

| Method | Path | Purpose |
|---|---|---|
| GET | `/projects` | List projects (status, phase, last activity, needs recovery?) |
| POST | `/projects` | Create (wizard payload) |
| GET | `/projects/:id/state` | Full snapshot for a screen refresh |
| POST | `/projects/:id/pause` · `/resume` | Pause / resume |
| GET | `/projects/:id/checkpoints` | Timeline |
| POST | `/projects/:id/checkpoints` | Manual checkpoint |
| POST | `/projects/:id/restart` | `{ checkpointId }` → fork |
| GET | `/projects/:id/events?after=` | Event backfill |
| GET | `/projects/:id/stream` | SSE live events |
| GET | `/projects/:id/agents/:aid` | Agent detail (mode, task, cost, session summary) |
| POST | `/projects/:id/agents/:aid/message` | Send steering/follow-up text to an agent |
| POST | `/projects/:id/agents/:aid/pause` · `/resume` · `/restart` | Per-agent control |
| GET | `/projects/:id/tasks` · `/tasks/:tid` | Board + detail |
| POST | `/projects/:id/tasks/:tid/reassign` · `/cancel` · `/retry` | Task control |
| GET | `/projects/:id/documents/:kind?version=` | Docs |
| POST | `/projects/:id/documents/:kind/review` | Approve / request changes / upload edit |
| GET | `/projects/:id/approvals?status=pending` | Attention queue |
| POST | `/projects/:id/approvals/:apid` | Resolve |
| GET | `/projects/:id/git` | Branches, worktrees, merge queue, stable SHA |
| GET | `/projects/:id/memory/search?q=` | Memory explorer |
| GET | `/projects/:id/graph/query` | Graph explorer (proxied to Graphify MCP) |
| GET | `/projects/:id/costs` | Spend breakdown |
| GET | `/env` | Environment report |

Auth is a bearer token from `~/.agileforge/service.json` (file mode `0600`). The daemon binds to `127.0.0.1` only.

---

## 27. Testing and evaluation

### 27.1 Unit and integration tests

- `packages/llm`: the fake provider replays recorded streams, so every other package's tests run **without network or cost**.
- `packages/gitops`: tests run against temp repos (create → worktree → conflict → merge-tree probe).
- `packages/checkpoints`: create → mutate → restore → assert byte-equal trees and DB rows.
- `packages/scheduler`: property tests make sure that, for random DAGs and leases, no two running tasks ever overlap paths.

### 27.2 Evaluating AgileForge itself

Keep a fixed set of **golden projects** in `evals/`:

| Size | Example | Checks |
|---|---|---|
| S | CLI todo app (greenfield) | Hidden test suite pass rate, cost, wall time |
| M | FastAPI + React CRUD with auth | Pass rate, merge conflicts, QA rejections, docs consistency |
| M | Add a feature to an existing open-source repo | Doesn't break existing tests; diff size |
| L | Data pipeline + dashboard from a CSV dataset | Requirements MET by verifier vs hidden checklist |

Run them after every meaningful change (nightly is fine). Track: pass rate, $ per project, minutes per project, parallel-merge conflict rate, verifier false-positive rate, and human interventions needed. **Change one thing at a time** (team size, edit strategy, debate rounds) and compare. This is how you find out whether parallel agents actually help your setup.

---

## 28. Roadmap

```mermaid
gantt
    title AgileForge build plan (indicative)
    dateFormat  YYYY-MM-DD
    axisFormat  %b %d
    section Foundation
    M0 Skeleton, store, events, llm (pi-ai)        :m0, 2026-11-24, 10d
    M1 One agent, one task, end to end              :m1, after m0, 14d
    section Safety and durability
    M2 Sandbox, policy, approvals, env preflight    :m2, after m1, 10d
    M3 Checkpoints, pause/resume, crash recovery    :m3, after m2, 10d
    section Team
    M4 Ingestion, graph, dual memory                :m4, after m3, 12d
    M5 Kickoff debate + 3 documents + SME review    :m5, after m4, 12d
    M6 Sprints, ceremonies, QA gate, merge queue    :m6, after m5, 14d
    M7 Parallel devs, contracts, leases, A2A        :m7, after m6, 14d
    section Polish
    M8 Verifier, RTM, advisor, supervisor           :m8, after m7, 10d
    M9 Full TUI, evals, hardening                   :m9, after m8, 14d
```

| Milestone | Exit criteria (you can demo this) |
|---|---|
| **M0** | `agileforge doctor` prints env report. Daemon starts, TUI connects and shows events. `llm` streams from 2 providers plus the fake |
| **M1** | One developer agent takes a hand-written task, edits in a worktree, runs tests, the integrator merges to `integrated`, and the TUI shows live diffs |
| **M2** | Writes outside the worktree are blocked by the sandbox. A missing tool raises an install/skip card, and skip creates a degraded mode |
| **M3** | Kill the daemon mid-task, restart, resume correctly. Restore an earlier checkpoint into a new timeline |
| **M4** | Point at a real repo: graph built, memory pack retrieved per task, private memory isolated (test proves it) |
| **M5** | Problem statement → debate → PRD/TA/DESIGN with valid Mermaid → approve/edit loop works |
| **M6** | 2-sprint project with 1 dev + QA: standups, review, retro docs written; `integrated` always green |
| **M7** | 2 devs in parallel on FE/BE with an agreed contract; zero clobbered files; conflicts resolved through the queue |
| **M8** | Verifier report against the PRD; advisor consulted on a stuck bug; supervisor catches a loop |
| **M9** | All design.md screens implemented; golden-project evals running nightly |

---

## 29. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Parallel agents step on each other | Broken integrated, wasted tokens | Contracts + leases + candidate-branch QA; low parallel caps; measure with evals |
| Debates go in circles | Cost, delay | Fixed rounds, judge, deadlock goes to you |
| Copied upstream code changes or breaks | Hard upgrades | Vendor at a pinned commit, `PROVENANCE.md`, wrap behind your own interfaces |
| Agents ignore the graph and grep everything | Context bloat | Hook hints on unscoped grep; graph tools listed first; measure in evals |
| Memory poisoning or stale facts | Wrong decisions | Promotion gate, provenance, quarantine, bi-temporal notes, graph refresh after merge |
| Cost blowups | Money | Budgets per project/sprint/agent, supervisor token-burn detector, cheap profiles for utility work |
| Sandbox gaps on some OS | Safety | `srt` on macOS/Linux; Docker adapter; `none` is loud and explicit |
| Flaky tests | False QA failures | Retry once, mark flaky, open fix task |
| Over-engineering before anything works | Never ships | M1 = one agent end to end before any ceremonies |

---

## 30. Appendix

### 30.1 Project config file

```yaml
# <repo>/.agileforge/project.yaml
name: commerce-insights
workspace_mode: isolated
team:
  max_developers: 3
  max_parallel_tasks: 2
  override_roster: null           # or a fixed roster list
ceremonies:
  standup_every_merged_tasks: 3
  standup_every_minutes: 45
  debate_max_rounds: 3
qa:
  require_candidate_pass: true
  flaky_retry: 1
sandbox: srt
budgets:
  project_usd: 40
  per_sprint_usd: 10
approvals:
  auto_approve: [ "shell:npm test*", "shell:bun test*" ]
  always_ask: [ env_install, network_access, test_oracle_change, merge_to_main ]
```

### 30.2 Directory of runtime data

```text
~/.agileforge/
├── service.json                  # daemon port + token (0600)
├── llm.yaml                      # profiles → models
├── keys.json                     # optional key store (0600) if not using env/keychain
├── models.json                   # optional catalog overrides
└── projects/<id>/
    ├── control.sqlite
    ├── snapshots/<ckpt-id>.sqlite
    ├── repo/                     # isolated mode clone
    ├── agents/<agent-id>/
    │   ├── session.jsonl         # session tree
    │   └── private/              # private memory
    └── logs/
```

### 30.3 Glossary

| Term | Meaning |
|---|---|
| **Integrated branch** | The latest code state that passed QA |
| **Candidate** | Temporary branch = integrated + one task, tested before integrated moves |
| **Lease** | Temporary exclusive right for one agent to write certain paths |
| **Contract** | Agreed, checkable interface between agents (API, schema, types) |
| **Checkpoint** | Restorable snapshot of code, memory, DB and agent sessions |
| **Timeline** | A history line; restarting from a checkpoint starts a new one |
| **Degraded mode** | Recorded decision to work without a capability (e.g. Docker) |
| **Profile (LLM)** | Named purpose (dev, judge, advisor…) that maps to a model in config |
| **Profile (agent)** | Markdown file defining a role's prompt, tools, permissions |
| **RTM** | Requirements traceability matrix: requirement → tasks → commits → tests |
| **Outbox** | Durable queue of side effects written in the same transaction as state |
