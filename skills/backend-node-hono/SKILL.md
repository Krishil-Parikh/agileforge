---
name: backend-node-hono
description: "TypeScript HTTP services with Hono on Bun or Node: routes, validation with zod, middleware and typed clients."
stack_tags: [hono, node, bun, typescript, backend, api, express]
required_tools: [read, edit, write, shell, run_tests]
---

# backend-node-hono

## When to use
The repo uses `hono` (or a similar minimal Node/Bun framework) for its API.

## Rules
1. Group routes per resource with `new Hono()` and mount them with `app.route("/things", things)`.
2. Validate every input with `zod` (`@hono/zod-validator` or manual `safeParse`) and return 400 with the issues.
3. Middleware order: request id, logging, auth, routes, then the error handler (`app.onError`). Never leak stack traces.
4. Export the app type (`export type AppType = typeof app`) so clients use `hc<AppType>()` instead of hand-written fetch wrappers.
5. Config from environment variables, read once at startup and validated with zod.
6. Keep handlers thin: business logic lives in plain functions that tests can call directly.

## Testing
- `app.request("/path", init)` in `bun test` / Vitest; no network needed.

## Common mistakes
- Returning `c.json()` without a status on errors (defaults to 200).
- Reading the request body twice.
