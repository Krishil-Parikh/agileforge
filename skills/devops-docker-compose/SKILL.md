---
name: devops-docker-compose
description: "Containerise services with Dockerfiles and docker compose: multi-stage builds, healthchecks, volumes and env config."
stack_tags: [docker, compose, docker-compose, containers, devops, infra]
required_tools: [read, edit, write, shell]
---

# devops-docker-compose

## When to use
The task adds or changes a Dockerfile, `compose.yaml`/`docker-compose.yml`, or local infra (databases, queues).

## Rules
1. Multi-stage builds: a build stage with dev deps, a slim runtime stage. Pin base images by tag (and digest when the project does).
2. Order layers for caching: copy lockfiles, install, then copy source. Add a `.dockerignore`.
3. Run as a non-root user in the runtime stage.
4. Every long-running service has a `healthcheck`; dependents use `depends_on: { svc: { condition: service_healthy } }`.
5. Configuration through environment variables and an `.env.example`; never bake secrets into images.
6. Named volumes for data; bind mounts only for local development.
7. Expose only the ports the host needs.

## Verification
- `docker compose config` must succeed; `docker compose up -d --wait` then hit the healthcheck.
- If Docker is unavailable in the sandbox, say so and validate the files statically.

## Common mistakes
- `latest` tags; `apt-get install` without `--no-install-recommends` and cache cleanup.
