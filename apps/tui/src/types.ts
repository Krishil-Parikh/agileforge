import type { DaemonClient } from "@agileforge/events";

export interface TuiOptions {
  connect: () => Promise<DaemonClient>;
  projectId?: string;
}
