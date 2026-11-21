// Environment scan types (TA §21). Structurally identical to the EnvCheck/EnvReport wire DTOs in @agileforge/events.

export type CheckStatus = "ok" | "missing" | "optional" | "outdated" | "degraded";

export interface ToolSpec {
  id: string;
  label: string;
  /** Binaries to try, in order (first found wins). */
  bins: string[];
  versionArgs?: string[];
  versionRe?: RegExp;
  /** Minimum version (semver-ish, compared numerically). */
  min?: string;
  /** Required by AgileForge itself (vs only by some projects). */
  core: boolean;
  /** Degraded mode recorded when the user skips it. */
  degradedMode?: string;
  /** Extra probe after the binary is found (e.g. docker daemon running). */
  probe?: { args: string[]; okDetail: string; failStatus: CheckStatus; failDetail: string };
}

export interface EnvCheck {
  id: string;
  label: string;
  needed: string;
  found: string | null;
  version: string | null;
  status: CheckStatus;
  neededBy: string[];
  installable: boolean;
  detail?: string;
}

export interface MachineInfo {
  os: string;
  arch: string;
  shell: string;
  cpus: number;
  ramGb: number;
  diskFreeGb: number | null;
}

export interface Need {
  tool: string;
  /** Why: "stack:docker", "task:T-021", "core". */
  neededBy: string;
  min?: string;
}
