# @agileforge/daemon

agileforged: wires packages together, owns the process lifecycle, serves the HTTP + SSE API.

## Public API

Everything is exported from `src/index.ts`. Other packages must import only from there.

## Depends on

- `@agileforge/orchestrator`
- `@agileforge/shared`
