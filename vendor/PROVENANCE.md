# Provenance ledger

One row per copied unit (TA §8.1). `Commit` is the pinned upstream SHA from `upstream.lock.json`.

| Local path | Source repo | Commit | Source path | Licence | Changes |
|---|---|---|---|---|---|
| vendor/dsh-superagent/src/app/effects.ts | deepseek-ai/dsh-superagent-prototype | 8c32a9dc5d | src/app/effects.ts | MIT | none |
| vendor/dsh-superagent/src/app/outbox.ts | deepseek-ai/dsh-superagent-prototype | 8c32a9dc5d | src/app/outbox.ts | MIT | none |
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
