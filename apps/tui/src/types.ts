import type { DaemonClient } from "@agileforge/events";

export interface TuiOptions {
  connect: () => Promise<DaemonClient>;
  projectId?: string;
  /** argv after `agileforge` (P12-10: --theme, --ascii, --reduced-motion, --no-color). */
  argv?: string[];
}
