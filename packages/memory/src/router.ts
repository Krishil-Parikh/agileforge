// One virtual filesystem, three backends (TA §13.2). Prefix routing adapted from DeepAgents' CompositeBackend
// (vendor/deepagents/libs/deepagents/src/backends/composite.ts @ cc136b0ef5): routes are normalised to a trailing
// slash, matched longest-first on path-segment boundaries ("/foo" never captures "/foobar"), and the prefix is
// stripped before the backend sees the key. AgileForge adds per-route access modes and owner checks:
//
//   /workspace/...       → the agent's git worktree          (read/write)
//   /project-memory/...  → <repo>/.team-memory/              (read; writes become promotion proposals)
//   /private/...         → the owner's private folder        (read/write, owner only)
//   /private/<other>/... → denied (cross-agent private access)
import { isAbsolute, join, normalize, relative, resolve, sep } from "node:path";

export type Access = "read" | "write";
export type Route = "workspace" | "project-memory" | "private";

export interface RouterRoots {
  workspace: string;
  projectMemory: string;
  /** Root holding every agent's private folder: <privateRoot>/<agentId>/. */
  privateRoot: string;
}

export type Resolution =
  | { ok: true; route: Route; realPath: string; key: string; mode: "direct" | "proposal" }
  | { ok: false; route: Route | null; reason: string };

const PREFIXES: Array<[string, Route]> = (
  [
    ["/project-memory/", "project-memory"],
    ["/workspace/", "workspace"],
    ["/private/", "private"],
  ] as Array<[string, Route]>
).sort((a, b) => b[0].length - a[0].length);

/** CompositeBackend.getBackendAndKey: longest prefix wins, prefix stripped, leading slash kept. */
export function splitRoute(virtualPath: string): { route: Route; key: string } | null {
  const p = virtualPath.replace(/\\/g, "/");
  for (const [prefix, route] of PREFIXES) {
    if (p === prefix.slice(0, -1) || p.startsWith(prefix)) {
      const suffix = p.substring(prefix.length);
      return { route, key: suffix ? `/${suffix}` : "/" };
    }
  }
  return null;
}

function inside(root: string, key: string): string | null {
  if (key.split(/[\\/]/).includes("..")) return null;
  const real = resolve(root, `.${normalize(key).replace(/\\/g, "/")}`);
  const rel = relative(resolve(root), real);
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  return real;
}

export class MemoryRouter {
  constructor(
    private readonly roots: RouterRoots,
    private readonly agentId: string,
    /** Every agent id in the project, so /private/<other>/... is denied explicitly (not just confined). */
    private readonly knownAgents: readonly string[] = [],
  ) {}

  /** The owner's private folder. */
  get privateDir(): string {
    return join(this.roots.privateRoot, this.agentId);
  }

  resolve(virtualPath: string, access: Access): Resolution {
    const s = splitRoute(virtualPath);
    if (!s)
      return {
        ok: false,
        route: null,
        reason: `unknown root: ${virtualPath} (use /workspace, /project-memory or /private)`,
      };
    if (s.route === "private") {
      // `/private/x` is the caller's own folder; `/private/<agentId>/x` is accepted only for the owner's id.
      const parts = s.key.split("/").filter(Boolean);
      let key = s.key;
      if (parts[0] && parts[0] !== this.agentId && this.knownAgents.includes(parts[0]))
        return { ok: false, route: "private", reason: `private memory of ${parts[0]} is owner-only` };
      if (parts[0] === this.agentId) key = `/${parts.slice(1).join("/")}`;
      const real = inside(this.privateDir, key);
      return real
        ? { ok: true, route: "private", realPath: real, key, mode: "direct" }
        : { ok: false, route: "private", reason: "path escapes the private folder" };
    }
    const root = s.route === "workspace" ? this.roots.workspace : this.roots.projectMemory;
    const real = inside(root, s.key);
    if (!real) return { ok: false, route: s.route, reason: `path escapes ${s.route}` };
    const mode = s.route === "project-memory" && access === "write" ? "proposal" : "direct";
    return { ok: true, route: s.route, realPath: real, key: s.key, mode };
  }
}

/**
 * Policy rules for the real paths (TA §13.2: "packages/policy rejects any cross-agent /private/ access").
 * Returned in the OpenCode permission format used by packages/policy: deny every other agent's private folder,
 * allow the owner's. Callers merge these ahead of a profile's own rules (deny wins).
 */
export function privateMemoryRules(privateRoot: string, ownerId: string): Record<string, "allow" | "deny"> {
  const root = resolve(privateRoot).split(sep).join("/");
  return { [`${root}/*`]: "deny", [`${root}/${ownerId}/*`]: "allow", [`${root}/${ownerId}`]: "allow" };
}
