---
name: testing-pytest
description: "Write and run pytest suites: fixtures, parametrisation, mocking external services and coverage of acceptance criteria."
stack_tags: [pytest, python, testing, tests]
required_tools: [read, edit, write, shell, run_tests]
---

# testing-pytest

## When to use
The project is Python and the task adds behaviour or fixes a bug.

## Rules
1. One test file per module (`tests/test_<module>.py`); tests are named for behaviour (`test_rejects_expired_token`).
2. Every acceptance criterion of the task (`REQ-xxx`) gets at least one test; mention the REQ id in the test docstring.
3. Fixtures for setup (`conftest.py`), `tmp_path` for files, `monkeypatch` for env vars.
4. `@pytest.mark.parametrize` instead of loops inside tests.
5. Never hit real external APIs: use `responses`/`respx`/VCR cassettes or a fake.
6. A bug fix starts with a failing test that reproduces it.
7. Keep tests deterministic: no sleeps, freeze time where needed.

## Running
- `pytest -q` (add `-x` while iterating, `-k name` to focus). The whole suite must pass before you commit.

## Common mistakes
- Asserting on log text or private attributes instead of behaviour.
- Shared mutable fixtures with `scope="session"` leaking state between tests.
