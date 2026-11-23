---
name: testing-playwright
description: "End-to-end browser tests with Playwright: user-facing locators, fixtures, network mocking and stable assertions."
stack_tags: [playwright, e2e, testing, browser, frontend, react, nextjs]
required_tools: [read, edit, write, shell, run_tests]
---

# testing-playwright

## When to use
The task needs a user flow verified in a real browser (QA gates, verifier checks of PRD flows).

## Rules
1. Locators by role, label or text (`getByRole('button', { name: 'Save' })`); `data-testid` only as a last resort. No CSS/XPath chains.
2. Web-first assertions (`await expect(locator).toBeVisible()`), never manual `waitForTimeout`.
3. One flow per test, independent and order-free; seed data through the API or fixtures, not through the UI of another test.
4. Mock third-party network calls with `page.route`; keep the app's own API real.
5. Configure `webServer` in `playwright.config` so tests start the app themselves.
6. Name tests after the requirement they prove (`REQ-004 user can reset password`).

## Running
- `npx playwright test` (install browsers once with `npx playwright install --with-deps chromium`). Use traces (`--trace on`) to debug failures.

## Common mistakes
- Tests depending on animation timing; disable animations in config instead.
