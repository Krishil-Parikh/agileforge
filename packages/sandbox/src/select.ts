// Picks the sandbox for a worker (TA §22.1, plan README deviation): srt → docker → none (explicit, loud).
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Sandbox, SandboxPolicy } from "@agileforge/kernel";
import { DockerSandbox, dockerAvailable } from "./docker.ts";
import { NoneSandbox } from "./none.ts";
import { DEFAULT_ALLOWED_DOMAINS, SrtSandbox, srtAvailability } from "./srt.ts";

export type SandboxKind = "srt" | "docker" | "none";

export interface SandboxChoice {
  kind: SandboxKind;
  /** Kinds that were tried and why they were skipped. */
  skipped: Array<{ kind: SandboxKind; reason: string; needsInstall?: boolean }>;
  /** Set when the fallback is `none`: record degraded mode `no_sandbox` and show it red. */
  degraded: boolean;
}

export async function chooseSandbox(preferred: SandboxKind = "srt", allowNone = true): Promise<SandboxChoice> {
  const order: SandboxKind[] =
    preferred === "none" ? ["none"] : preferred === "docker" ? ["docker", "srt"] : ["srt", "docker"];
  const skipped: SandboxChoice["skipped"] = [];
  for (const k of order) {
    if (k === "srt") {
      const a = await srtAvailability();
      if (a.available) return { kind: "srt", skipped, degraded: false };
      skipped.push({
        kind: "srt",
        reason: a.reason ?? "unavailable",
        ...(a.needsInstall ? { needsInstall: true } : {}),
      });
    } else if (k === "docker") {
      const a = dockerAvailable();
      if (a.available) return { kind: "docker", skipped, degraded: false };
      skipped.push({ kind: "docker", reason: a.reason ?? "unavailable" });
    } else return { kind: "none", skipped, degraded: true };
  }
  if (!allowNone) throw new Error(`no sandbox available: ${skipped.map((s) => `${s.kind}: ${s.reason}`).join("; ")}`);
  return { kind: "none", skipped, degraded: true };
}

/** Policy for an agent (TA §22.1): writable = own worktree + own private memory + tmp; secrets and other agents unreadable. */
export function agentPolicy(opts: {
  worktree: string;
  privateDir: string;
  otherPrivateDirs?: string[];
  network?: SandboxPolicy["network"];
}): SandboxPolicy {
  const home = homedir();
  return {
    writable: [opts.worktree, opts.privateDir, tmpdir()],
    denyRead: [
      join(home, ".ssh"),
      join(home, ".aws"),
      join(home, ".gnupg"),
      join(home, ".config", "gh"),
      join(home, ".docker", "config.json"),
      join(home, ".agileforge", "keys.json"),
      join(home, ".agileforge", "service.json"),
      ...(opts.otherPrivateDirs ?? []),
    ],
    network: opts.network ?? { allow: DEFAULT_ALLOWED_DOMAINS },
  };
}

export function createSandbox(kind: SandboxKind, policy: SandboxPolicy): Sandbox {
  if (kind === "srt") return new SrtSandbox(policy);
  if (kind === "docker") return new DockerSandbox(policy);
  return new NoneSandbox(policy);
}
