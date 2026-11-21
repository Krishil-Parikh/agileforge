// Runtime data layout (TA §30.2).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { agileforgeHomeDir } from "@agileforge/events";

export interface ProjectPaths {
  root: string;
  control: string;
  snapshots: string;
  repo: string;
  agents: string;
  logs: string;
}

export function homeDir(): string {
  return agileforgeHomeDir();
}

export function projectsDir(home = homeDir()): string {
  return join(home, "projects");
}

export function projectPaths(id: string, home = homeDir()): ProjectPaths {
  const root = join(projectsDir(home), id);
  return {
    root,
    control: join(root, "control.sqlite"),
    snapshots: join(root, "snapshots"),
    repo: join(root, "repo"),
    agents: join(root, "agents"),
    logs: join(root, "logs"),
  };
}

export function agentPaths(projectId: string, agentId: string, home = homeDir()) {
  const root = join(projectPaths(projectId, home).agents, agentId);
  return { root, session: join(root, "session.jsonl"), private: join(root, "private") };
}

export function ensureProjectDirs(p: ProjectPaths): void {
  for (const d of [p.root, p.snapshots, p.agents, p.logs]) mkdirSync(d, { recursive: true });
}
