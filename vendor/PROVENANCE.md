# Provenance ledger

One row per copied unit (TA §8.1). `Commit` is the pinned upstream SHA from `upstream.lock.json`.

| Local path | Source repo | Commit | Source path | Licence | Changes |
|---|---|---|---|---|---|
| vendor/dsh-superagent/src/app/effects.ts | deepseek-ai/dsh-superagent-prototype | 8c32a9dc5d | src/app/effects.ts | MIT | none |
| vendor/dsh-superagent/src/app/outbox.ts | deepseek-ai/dsh-superagent-prototype | 8c32a9dc5d | src/app/outbox.ts | MIT | none |
| vendor/dsh-superagent/src/core/stage.ts | deepseek-ai/dsh-superagent-prototype | 8c32a9dc5d | src/core/stage.ts | MIT | none (verbatim copy; its `./model.ts` helpers are re-implemented in the adapted `packages/scheduler/src/stages.ts`) |
| vendor/opencode/packages/server/src/event-feed.ts | anomalyco/opencode | 7f513b15b7 | packages/server/src/event-feed.ts | MIT | none |
| vendor/pi/ai/ | earendil-works/pi | 780bf31fca | packages/ai (src, package.json, README) | MIT | none |
| vendor/pi/schema/ | earendil-works/pi | 780bf31fca | packages/schema (src, package.json) | MIT | none |
| vendor/pi/telemetry/ | earendil-works/pi | 780bf31fca | packages/telemetry (src, package.json) | MIT | none |
| vendor/pi/*/package.json | earendil-works/pi | 780bf31fca | packages/*/package.json | MIT | exports point at src/*.ts; deps trimmed to @google/genai, openai, partial-json (scripts/vendor-pi-workspace.ts) |
| vendor/oh-my-pi/packages/coding-agent/src/config/model-roles.ts | can1357/oh-my-pi | 2843591798 | packages/coding-agent/src/config/model-roles.ts | MIT | none |
| vendor/deepseek-harness/packages/llm/llm-deepseek/src/index.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/llm/llm-deepseek/src/index.ts | MIT | none |
| vendor/deepseek-harness/packages/llm/deepseek-llm-api-extensions/src/index.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/llm/deepseek-llm-api-extensions/src/index.ts | MIT | none |
| vendor/opencode/packages/core/src/credential.ts | anomalyco/opencode | 7f513b15b7 | packages/core/src/credential.ts | MIT | none |
| vendor/opencode/packages/client/src/service.ts | anomalyco/opencode | 7f513b15b7 | packages/client/src/service.ts | MIT | none |
| vendor/opencode/packages/client/src/service-probe.ts | anomalyco/opencode | 7f513b15b7 | packages/client/src/service-probe.ts | MIT | none |
| vendor/opencode/packages/client/src/service-contender.ts | anomalyco/opencode | 7f513b15b7 | packages/client/src/service-contender.ts | MIT | none |
| vendor/opencode/packages/client/src/service-timing.ts | anomalyco/opencode | 7f513b15b7 | packages/client/src/service-timing.ts | MIT | none |
| vendor/opencode/packages/client/src/service-version.ts | anomalyco/opencode | 7f513b15b7 | packages/client/src/service-version.ts | MIT | none |
| vendor/opencode/packages/client/src/promise/service.ts | anomalyco/opencode | 7f513b15b7 | packages/client/src/promise/service.ts | MIT | none |
| vendor/pi/packages/agent/src/agent-loop.ts | earendil-works/pi | 780bf31fca | packages/agent/src/agent-loop.ts | MIT | none |
| vendor/pi/packages/agent/src/agent.ts | earendil-works/pi | 780bf31fca | packages/agent/src/agent.ts | MIT | none |
| vendor/pi/packages/agent/src/types.ts | earendil-works/pi | 780bf31fca | packages/agent/src/types.ts | MIT | none |
| vendor/pi/packages/agent/src/index.ts | earendil-works/pi | 780bf31fca | packages/agent/src/index.ts | MIT | none |
| vendor/pi/packages/agent/src/stream-fn.ts | earendil-works/pi | 780bf31fca | packages/agent/src/stream-fn.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/session-manager.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/session-manager.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/bash-executor.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/bash-executor.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/skills.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/skills.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/resource-loader.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/resource-loader.ts | MIT | none (AGENTS.md / CLAUDE.md context-file loader: loadContextFileFromDir, loadProjectContextFiles) |
| vendor/pi/packages/coding-agent/src/utils/frontmatter.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/utils/frontmatter.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/tools/edit.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/tools/edit.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/tools/edit-diff.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/tools/edit-diff.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/tools/truncate.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/tools/truncate.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/tools/read.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/tools/read.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/tools/write.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/tools/write.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/tools/grep.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/tools/grep.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/tools/find.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/tools/find.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/tools/ls.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/tools/ls.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/tools/path-utils.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/tools/path-utils.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/tools/output-accumulator.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/tools/output-accumulator.ts | MIT | none |
| vendor/pi/packages/coding-agent/src/core/tools/file-mutation-queue.ts | earendil-works/pi | 780bf31fca | packages/coding-agent/src/core/tools/file-mutation-queue.ts | MIT | none |
| vendor/oh-my-pi/crates/edit/prompts/hashline.md | can1357/oh-my-pi | 2843591798 | crates/edit/prompts/hashline.md | MIT | none |
| vendor/oh-my-pi/crates/edit/src/modes/hashline/format.rs | can1357/oh-my-pi | 2843591798 | crates/edit/src/modes/hashline/format.rs | MIT | none |
| vendor/oh-my-pi/crates/edit/src/modes/hashline/mismatch.rs | can1357/oh-my-pi | 2843591798 | crates/edit/src/modes/hashline/mismatch.rs | MIT | none |
| vendor/oh-my-pi/crates/edit/src/modes/hashline/types.rs | can1357/oh-my-pi | 2843591798 | crates/edit/src/modes/hashline/types.rs | MIT | none |
| vendor/oh-my-pi/crates/edit/src/modes/hashline/apply.rs | can1357/oh-my-pi | 2843591798 | crates/edit/src/modes/hashline/apply.rs | MIT | none |
| vendor/oh-my-pi/crates/edit/src/store.rs | can1357/oh-my-pi | 2843591798 | crates/edit/src/store.rs | MIT | none |
| vendor/dsh-superagent/src/executor/background.ts | deepseek-ai/dsh-superagent-prototype | 8c32a9dc5d | src/executor/background.ts | MIT | none |
| vendor/opencode/packages/core/src/config/plugin/compaction.ts | anomalyco/opencode | 7f513b15b7 | packages/core/src/config/plugin/compaction.ts | MIT | none |
| vendor/opencode/packages/core/src/config/plugin/worktree.ts | anomalyco/opencode | 7f513b15b7 | packages/core/src/config/plugin/worktree.ts | MIT | none |
| vendor/opencode/packages/core/src/plugin/agent.ts | anomalyco/opencode | 7f513b15b7 | packages/core/src/plugin/agent.ts | MIT | none |
| vendor/opencode/packages/core/src/session/compaction.ts | anomalyco/opencode | 7f513b15b7 | packages/core/src/session/compaction.ts | MIT | none |
| vendor/opencode/packages/core/src/worktree.ts | anomalyco/opencode | 7f513b15b7 | packages/core/src/worktree.ts | MIT | none |
| vendor/opencode/packages/core/src/worktree/git.ts | anomalyco/opencode | 7f513b15b7 | packages/core/src/worktree/git.ts | MIT | none |
| vendor/opencode/packages/core/src/worktree/directory.ts | anomalyco/opencode | 7f513b15b7 | packages/core/src/worktree/directory.ts | MIT | none |
| vendor/sandbox-runtime/{src,README.md,package.json} | anthropics/sandbox-runtime | 0bbebed0aa | src/, README.md, package.json | Apache-2.0 | none (runtime uses the published npm package @anthropic-ai/sandbox-runtime for its prebuilt srt-win.exe / seccomp helpers) |
| vendor/opencode/packages/core/src/permission.ts | anomalyco/opencode | 7f513b15b7 | packages/core/src/permission.ts | MIT | none |
| vendor/opencode/packages/core/src/util/wildcard.ts | anomalyco/opencode | 7f513b15b7 | packages/core/src/util/wildcard.ts | MIT | none |
| vendor/opencode/packages/core/src/v1/config/permission.ts | anomalyco/opencode | 7f513b15b7 | packages/core/src/v1/config/permission.ts | MIT | none |
| vendor/opencode/packages/core/src/shell/permissions.ts | anomalyco/opencode | 7f513b15b7 | packages/core/src/shell/permissions.ts | MIT | none |
| vendor/deepagents/libs/deepagents/src/backends/composite.ts | langchain-ai/deepagentsjs | cc136b0ef5 | libs/deepagents/src/backends/composite.ts | MIT | none |
| vendor/deepagents/libs/deepagents/src/backends/filesystem.ts | langchain-ai/deepagentsjs | cc136b0ef5 | libs/deepagents/src/backends/filesystem.ts | MIT | none |
| vendor/deepagents/libs/deepagents/src/backends/index.ts | langchain-ai/deepagentsjs | cc136b0ef5 | libs/deepagents/src/backends/index.ts | MIT | none |
| vendor/pi/mcp/ | earendil-works/pi | 780bf31fca | packages/mcp (oauth/ and testing/ omitted) | MIT | exports → src (vendor-pi-workspace.ts) |
| packages/graphify/ | Graphify-Labs/graphify | 3671f31124 | graphify/{ids,detect,extract,extractors/engine,build,cluster,analyze,report,export,serve,cache,llm}.py | Apache-2.0 / MIT | **TypeScript port** (Python upstream, cannot be copied verbatim): same pipeline, schema, ids, confidence rules, clustering (networkx Louvain fallback), analysis, report format, query scoring and MCP tool surface. See packages/graphify/README.md and NOTICE |
| vendor/oh-my-pi/packages/coding-agent/src/exec/non-interactive-env.ts | can1357/oh-my-pi | 2843591798 | packages/coding-agent/src/exec/non-interactive-env.ts | MIT | none |
| vendor/oh-my-pi/packages/coding-agent/src/lsp/ | can1357/oh-my-pi | 2843591798 | packages/coding-agent/src/lsp (whole module, incl. clients/, mux/, defaults.json) | MIT | none |
| vendor/oh-my-pi/packages/coding-agent/src/jsonrpc/message-framing.ts | can1357/oh-my-pi | 2843591798 | packages/coding-agent/src/jsonrpc/message-framing.ts | MIT | none |
| vendor/oh-my-pi/packages/coding-agent/src/tools/conflict-detect.ts | can1357/oh-my-pi | 2843591798 | packages/coding-agent/src/tools/conflict-detect.ts | MIT | none |
| vendor/oh-my-pi/packages/tui/src/tools/conflict-detect.ts | can1357/oh-my-pi | 2843591798 | packages/tui/src/tools/conflict-detect.ts | MIT | none |
| vendor/oh-my-pi/packages/tui/src/lang-from-path.ts | can1357/oh-my-pi | 2843591798 | packages/tui/src/lang-from-path.ts | MIT | none |
| vendor/oh-my-pi/packages/coding-agent/src/advisor/ | can1357/oh-my-pi | 2843591798 | packages/coding-agent/src/advisor (whole module) | MIT | none |
| vendor/oh-my-pi/packages/coding-agent/src/prompts/advisor/ | can1357/oh-my-pi | 2843591798 | packages/coding-agent/src/prompts/advisor | MIT | none |
| vendor/oh-my-pi/packages/ai/src/utils/tool-call-loop-guard.ts | can1357/oh-my-pi | 2843591798 | packages/ai/src/utils/tool-call-loop-guard.ts | MIT | none |
| vendor/deepseek-harness/packages/shell/shell/src/index.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/shell/shell/src/index.ts | MIT | none |
| vendor/deepseek-harness/packages/shell/shell/src/types.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/shell/shell/src/types.ts | MIT | none |
| vendor/deepseek-harness/packages/shell/shell/src/render.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/shell/shell/src/render.ts | MIT | none |
| vendor/deepseek-harness/packages/sandbox/sandbox/src/index.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/sandbox/sandbox/src/index.ts | MIT | none |
| vendor/deepseek-harness/packages/sandbox/sandbox/src/escalation.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/sandbox/sandbox/src/escalation.ts | MIT | none |
| vendor/deepseek-harness/packages/sandbox/sandbox/src/roots.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/sandbox/sandbox/src/roots.ts | MIT | none |
| vendor/deepseek-harness/packages/sandbox/sandbox/src/diagnostics.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/sandbox/sandbox/src/diagnostics.ts | MIT | none |
| vendor/deepseek-harness/packages/sandbox/sandbox/src/locales.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/sandbox/sandbox/src/locales.ts | MIT | none |
| vendor/deepseek-harness/packages/fs/fs/src/index.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/fs/fs/src/index.ts | MIT | none |
| vendor/deepseek-harness/packages/fs/fs/src/types.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/fs/fs/src/types.ts | MIT | none |
| vendor/deepseek-harness/packages/fs/fs/src/errno.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/fs/fs/src/errno.ts | MIT | none |
| vendor/deepseek-harness/packages/lsp/lsp/src/index.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/lsp/lsp/src/index.ts | MIT | none |
| vendor/deepseek-harness/packages/lsp/lsp/src/types.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/lsp/lsp/src/types.ts | MIT | none |
| vendor/deepseek-harness/packages/lsp/lsp/src/brand.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/lsp/lsp/src/brand.ts | MIT | none |
| vendor/deepseek-harness/packages/preset/agent-preset-registry/src/index.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/preset/agent-preset-registry/src/index.ts | MIT | none |
| vendor/deepseek-harness/packages/preset/agent-preset-registry/src/preset.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/preset/agent-preset-registry/src/preset.ts | MIT | none |
| vendor/deepseek-harness/packages/preset/agent-preset-registry/src/definition.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/preset/agent-preset-registry/src/definition.ts | MIT | none |
| vendor/deepseek-harness/packages/preset/agent-preset-registry/src/types.ts | deepseek-ai/deepseek-harness | 2e39e70496 | packages/preset/agent-preset-registry/src/types.ts | MIT | none |
| vendor/deepseek-harness/.agents/notes/implemented/architecture/2026-06-13-capability-seams.md | deepseek-ai/deepseek-harness | 2e39e70496 | .agents/notes/implemented/architecture/2026-06-13-capability-seams.md | MIT | none |
| apps/web/ | engineering council (the maintainers' own repository) | 59f66aa45e | frontend/agentic-scrum-control-plane | own work | copied, then bound to the AgileForge gateway; `src/{api,app/Live*,components/{ui,palette},views/{projects,workbench}}` are new here |
| apps/gateway/src/standup/{state,view,transcript}.ts | engineering council (the maintainers' own repository) | 59f66aa45e | standup/{state,presentation,transcript}.py | own work | **TypeScript port** |
| apps/web/src/views/standup/call/ | Atoll92/agent-standup | see THIRD_PARTY_NOTICES.md | ideas and some logic of its call screen | MIT | rewritten in React and TypeScript |
