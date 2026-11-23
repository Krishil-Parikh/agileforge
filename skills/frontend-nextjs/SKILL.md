---
name: frontend-nextjs
description: "Next.js App Router work: server/client components, route handlers, data fetching, caching and metadata."
stack_tags: [nextjs, next, react, typescript, frontend]
required_tools: [read, edit, write, shell, run_tests]
---

# frontend-nextjs

## When to use
The repo has `next` in `package.json` and an `app/` (App Router) or `pages/` directory.

## Rules
1. Components are Server Components by default. Add `"use client"` only to the smallest leaf that needs state, effects or browser APIs.
2. Fetch data on the server (async components, route handlers in `app/api/**/route.ts`). Never ship secrets to client components; only `NEXT_PUBLIC_*` env vars reach the browser.
3. Mutations: Server Actions or route handlers; revalidate with `revalidatePath`/`revalidateTag` after writes.
4. Each route segment gets `loading.tsx` and `error.tsx` when it fetches data.
5. Use `next/link`, `next/image` and the Metadata API instead of raw tags.
6. Follow the existing router: do not mix `pages/` and `app/` for the same route.

## Testing
- Component tests with the configured runner; Playwright for flows (see `testing-playwright`).
- `npm run build` must pass: type errors and invalid server/client boundaries only show up there.

## Common mistakes
- Importing a server-only module (db client, fs) into a client component.
- Reading `cookies()`/`headers()` and expecting static rendering.
