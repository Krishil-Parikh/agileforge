// Environment scan (TA §21.1): OS, shell, toolchains, package managers, LSPs, disk, RAM.
// Model-provider reachability is NOT checked here: that is LLM work and lives in @agileforge/llm (rule P2).

import { statfsSync } from "node:fs";
import { cpus, freemem, arch as osArch, platform, totalmem } from "node:os";
import { PACKAGE_MANAGERS, TOOLS } from "./tools.ts";
import type { CheckStatus, EnvCheck, MachineInfo, Need, ToolSpec } from "./types.ts";

export type Runner = (cmd: string[], timeoutMs?: number) => { code: number; out: string } | null;

export const defaultRunner: Runner = (cmd, timeoutMs = 8000) => {
  const bin = Bun.which(cmd[0]!);
  if (!bin) return null;
  try {
    const p = Bun.spawnSync([bin, ...cmd.slice(1)], {
      windowsHide: true,
      stdout: "pipe",
      stderr: "pipe",
      timeout: timeoutMs,
      env: process.env,
    });
    return { code: p.exitCode ?? 1, out: `${p.stdout.toString()}\n${p.stderr.toString()}`.trim() };
  } catch {
    return null;
  }
};

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function checkTool(spec: ToolSpec, run: Runner = defaultRunner, neededBy: string[] = []): EnvCheck {
  const needed = spec.min ? `>= ${spec.min}` : "any";
  const required = spec.core || neededBy.length > 0;
  for (const bin of spec.bins) {
    const r = run([bin, ...(spec.versionArgs ?? ["--version"])]);
    if (!r) continue;
    const version = spec.versionRe?.exec(r.out)?.[1] ?? null;
    let status: CheckStatus = "ok";
    let detail: string | undefined;
    if (spec.min && version && compareVersions(version, spec.min) < 0) {
      status = "outdated";
      detail = `found ${version}, need ${needed}`;
    }
    if (status === "ok" && spec.probe) {
      const pr = run([bin, ...spec.probe.args], 6000);
      if (pr && pr.code === 0) detail = spec.probe.okDetail;
      else {
        status = spec.probe.failStatus;
        detail = spec.probe.failDetail;
      }
    }
    return {
      id: spec.id,
      label: spec.label,
      needed,
      found: bin,
      version,
      status,
      neededBy,
      installable: status !== "ok",
      ...(detail ? { detail } : {}),
    };
  }
  return {
    id: spec.id,
    label: spec.label,
    needed,
    found: null,
    version: null,
    status: required ? "missing" : "optional",
    neededBy,
    installable: true,
  };
}

function shellName(): string {
  if (process.platform === "win32")
    return process.env.MSYSTEM ? "git-bash" : process.env.PSModulePath ? "powershell" : "cmd";
  return (process.env.SHELL ?? "sh").split("/").pop() ?? "sh";
}

export function machineInfo(dir = process.cwd()): MachineInfo {
  let diskFreeGb: number | null = null;
  try {
    const s = statfsSync(dir);
    diskFreeGb = Math.round(((s.bavail * s.bsize) / 1024 ** 3) * 10) / 10;
  } catch {}
  return {
    os: `${platform()}`,
    arch: osArch(),
    shell: shellName(),
    cpus: cpus().length,
    ramGb: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
    diskFreeGb,
  };
}

export interface ScanResult {
  machine: MachineInfo;
  checks: EnvCheck[];
  packageManagers: string[];
  freeRamGb: number;
}

/** Scans every known tool; `needs` marks tools required by the current project/tasks. */
export function scan(needs: Need[] = [], run: Runner = defaultRunner): ScanResult {
  const byTool = new Map<string, string[]>();
  for (const n of needs) byTool.set(n.tool, [...(byTool.get(n.tool) ?? []), n.neededBy]);
  const checks = TOOLS.map((t) => checkTool(t, run, byTool.get(t.id) ?? []));
  const packageManagers = PACKAGE_MANAGERS.filter((t) => checkTool(t, run).found).map((t) => t.id);
  return { machine: machineInfo(), checks, packageManagers, freeRamGb: Math.round((freemem() / 1024 ** 3) * 10) / 10 };
}

export function summarize(checks: EnvCheck[]): { ok: number; missing: number; optional: number } {
  return {
    ok: checks.filter((c) => c.status === "ok").length,
    missing: checks.filter((c) => c.status === "missing" || c.status === "outdated" || c.status === "degraded").length,
    optional: checks.filter((c) => c.status === "optional").length,
  };
}
