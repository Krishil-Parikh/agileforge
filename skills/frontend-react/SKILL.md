---
name: frontend-react
description: "Build React UI (components, state, data fetching, forms, accessibility) in Vite or CRA apps."
stack_tags: [react, vite, jsx, tsx, typescript, javascript, frontend]
required_tools: [read, edit, write, shell, run_tests]
---

# frontend-react

## When to use
The task changes React components, hooks, routing or client state.

## Rules
1. Function components and hooks only. One component per file; file name = component name.
2. Keep server state (fetched data) out of global stores; use the project's data layer (TanStack Query, SWR or plain `fetch` in hooks). Check `package.json` before adding a library.
3. Derive, don't duplicate: compute values from props/state instead of syncing copies with `useEffect`.
4. Every interactive element is keyboard reachable and labelled (`<label for>`, `aria-*` only when no native element fits).
5. Types: no `any`. API response types live in one module (for example `src/types`).
6. Loading, empty and error states are part of the task, not polish. Render all three.

## Testing
- Unit/component tests with the existing runner (Vitest or Jest) and Testing Library: query by role/label, not by class.
- Run `npm test` / `bun test` before committing.

## Common mistakes
- Missing `key` on list items, or using the array index as key for reorderable lists.
- Effects without cleanup (timers, subscriptions, `AbortController` for fetches).
- Mutating state objects in place.
