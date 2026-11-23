---
name: devops-github-actions
description: "GitHub Actions CI: workflows for test/lint/build, caching, matrices, secrets and required checks."
stack_tags: [github-actions, ci, github, devops, yaml]
required_tools: [read, edit, write, shell]
---

# devops-github-actions

## When to use
The task adds or changes `.github/workflows/*.yml`.

## Rules
1. Trigger on `pull_request` and `push` to the default branch; add `concurrency` with `cancel-in-progress: true` for PRs.
2. Least privilege: top-level `permissions: contents: read`; grant more per job only when needed.
3. Pin third-party actions to a full commit SHA (first-party `actions/*` to a major tag is acceptable if the project does so).
4. Use the setup action's built-in cache (`setup-node` `cache:`, `setup-python` `cache:`, `oven-sh/setup-bun`) instead of hand-rolled caches.
5. Matrices for OS/runtime versions only when they matter; keep the main job fast.
6. Secrets only via `${{ secrets.X }}`, never echoed; forks don't get secrets, so PR jobs must not depend on them.
7. The workflow runs the same commands a developer runs locally (`bun test`, `pytest`), nothing CI-only.

## Verification
- Validate YAML syntax locally; `actionlint` if available.

## Common mistakes
- `pull_request_target` with checkout of PR code (a security hole).
- Steps that pass because a failure is piped away (`| tee` without `set -o pipefail`).
