// What a snapshot is built from, read from the daemon API. Owner: apps/gateway.
import type { ApprovalView, ProjectState } from "@agileforge/events";
import type { ProjectFeed } from "./feed.ts";
import type { WireArtifact } from "./wire.ts";

export interface SprintOverview {
  id: string;
  number: number;
  goal: string;
  status: string;
  startedAt: number | null;
  completedAt: number | null;
  tasks: number;
  done: number;
}

export interface Overview {
  started: boolean;
  createdAt: number;
  wizard: Record<string, unknown> | null;
  sprints: SprintOverview[];
  backlog?: { id: string; title: string }[];
}

export interface Sources {
  state: ProjectState;
  overview: Overview;
  approvals: ApprovalView[];
  skills: { name: string; description: string }[];
  artifacts: WireArtifact[];
  feed: ProjectFeed;
}
