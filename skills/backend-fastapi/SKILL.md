---
name: backend-fastapi
description: "Python FastAPI services: routers, Pydantic models, dependency injection, async DB access and error handling."
stack_tags: [fastapi, python, pydantic, uvicorn, backend, api]
required_tools: [read, edit, write, shell, run_tests]
---

# backend-fastapi

## When to use
The repo imports `fastapi`, or the task adds or changes HTTP endpoints in Python.

## Rules
1. One `APIRouter` per resource under `routers/` (or the existing layout); `main.py` only wires routers and middleware.
2. Request and response bodies are Pydantic models (`BaseModel`); set `response_model` on every route. Never return ORM objects directly.
3. Shared resources (DB sessions, settings, current user) come from `Depends(...)`, not module globals.
4. Async routes must not call blocking I/O; use async drivers or `run_in_threadpool`.
5. Errors: raise `HTTPException` with a stable `detail`; validation is FastAPI's job (422), do not re-validate by hand.
6. Settings via `pydantic-settings` from environment variables; no secrets in code.
7. Keep the OpenAPI schema accurate: it is the contract other agents build against.

## Testing
- `pytest` with `fastapi.testclient.TestClient` (or `httpx.AsyncClient`); override dependencies with `app.dependency_overrides`.
- Run `pytest -q` before committing.

## Common mistakes
- Mutable default arguments in models; use `Field(default_factory=list)`.
- Forgetting `await` on async DB calls.
