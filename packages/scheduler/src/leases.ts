// Path leases (plan P10-01; TA §16.5): a task may write only inside its granted lease globs; leases are
// exclusive per path pattern, expire after 30 minutes and are renewed on activity. Conflicting requests do
// NOT queue — the requester gets the holder's identity and a heads-up message is sent to the holder
// ("release it or let it go stale"). Overlap between globs is conservative: a match either way is a clash.

import { newId } from "@agileforge/shared";
import type { LeaseRow, Store } from "@agileforge/store";

export const LEASE_TTL_MS = 30 * 60_000;

const LEAF_GLOBS = ["src", "test", "docs", "api", "web", "db", "infra", "scripts", "qa"];

/** Glob → anchored regex (** spans segments and matches the directory itself; * is in-segment). */
function toRe(g: string): RegExp {
  const trailing = g.endsWith("/**");
  const core = (trailing ? g.slice(0, -3) : g).replace(/^\.\//, "").replace(/\/+$/, "");
  const rx = core
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${rx}${trailing ? "(?:/.*)?" : ""}$`);
}

/** Concrete-path coverage by a glob pattern. */
export const covers = (pattern: string, path: string): boolean => toRe(pattern).test(path);

/** Glob-vs-glob clash: each pattern tested as a string against the other's regex; equal patterns clash. */
export function globsClash(a: string, b: string): boolean {
  if (a === b) return true;
  return toRe(a).test(b) || toRe(b).test(a);
}

export interface GrantResult {
  granted: string[];
  denied: { pattern: string; holderTaskId: string; expiresAt: number }[];
}

export class LeaseManager {
  constructor(
    private readonly store: Store,
    private readonly now: () => number = Date.now,
  ) {}

  active(): LeaseRow[] {
    const n = this.now();
    return this.store.all<LeaseRow>("SELECT * FROM leases WHERE released_at IS NULL AND expires_at > $n", { n });
  }

  /** Task-granted, unexpired lease patterns. */
  heldBy(taskId: string): string[] {
    const n = this.now();
    return this.store
      .all<LeaseRow>("SELECT * FROM leases WHERE task_id=$t AND released_at IS NULL AND expires_at > $n", {
        t: taskId,
        n,
      })
      .map((l) => l.pattern);
  }

  /** Grant every pattern that clashes with no OTHER task's active lease; report the rest with holder info. */
  acquire(taskId: string, agentId: string, patterns: string[]): GrantResult {
    const active = this.active().filter((l) => l.task_id !== taskId);
    const granted: string[] = [];
    const denied: GrantResult["denied"] = [];
    for (const pattern of patterns) {
      const clash = active.find((l) => globsClash(l.pattern, pattern));
      if (clash) {
        denied.push({ pattern, holderTaskId: clash.task_id, expiresAt: clash.expires_at });
        continue;
      }
      // Internally consistent: two patterns of the SAME task may overlap freely (one grant each).
      if (this.heldBy(taskId).some((p) => globsClash(p, pattern))) continue;
      const row: LeaseRow = {
        id: newId("lse"),
        task_id: taskId,
        agent_id: agentId,
        pattern,
        mode: "exclusive_write",
        acquired_at: this.now(),
        expires_at: this.now() + LEASE_TTL_MS,
        released_at: null,
      };
      this.store.run(
        "INSERT INTO leases (id, task_id, agent_id, pattern, mode, acquired_at, expires_at, released_at) VALUES ($id, $t, $a, $p, $m, $c, $e, NULL)",
        {
          id: row.id,
          t: row.task_id,
          a: row.agent_id,
          p: row.pattern,
          m: row.mode,
          c: row.acquired_at,
          e: row.expires_at,
        },
      );
      granted.push(pattern);
    }
    return { granted, denied };
  }

  /** Renew every unexpired lease of the task (activity touches the expiry). Returns the renewal count. */
  touch(taskId: string): number {
    const r = this.store.run(
      "UPDATE leases SET expires_at = $e WHERE task_id=$t AND released_at IS NULL AND expires_at > $n",
      {
        e: this.now() + LEASE_TTL_MS,
        t: taskId,
        n: this.now(),
      },
    );
    return r.changes;
  }

  release(taskId: string): number {
    const r = this.store.run("UPDATE leases SET released_at=$n WHERE task_id=$t AND released_at IS NULL", {
      n: this.now(),
      t: taskId,
    });
    return r.changes;
  }

  /** The write gate: does `taskId` hold a live lease covering `path`? */
  canWrite(taskId: string, path: string): boolean {
    return this.heldBy(taskId).some((p) => covers(p, path) || path.startsWith(p.replace(/\/?\*+.*$/, "")));
  }

  /**
   * A lease request from `taskId` to whoever holds `pattern`: no queueing, just the holder identity and an
   * expiry; the caller (orchestrator) turns it into a heads-up message to the holder.
   */
  request(_taskId: string, pattern: string): { holderTaskId: string; expiresAt: number } | null {
    const clash = this.active().find((l) => globsClash(l.pattern, pattern));
    return clash ? { holderTaskId: clash.task_id, expiresAt: clash.expires_at } : null;
  }
}

/** Small deterministic RNG for the property tests (seeded, no dependency outside the workspace allow-list). */
export function rng(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 0x100000000;
  };
}

export { LEAF_GLOBS };
