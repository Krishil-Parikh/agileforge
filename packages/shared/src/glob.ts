// Glob matching shared by leases, contract checks and the scheduler (TA §16.5). `**` spans path segments and
// also matches the directory itself; `*` stays within one segment. A trailing /** pattern additionally matches
// literal pattern-strings it covers, which is how glob-vs-glob clash tests reuse the same engine.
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

/** Concrete path (or pattern string) coverage by a glob. */
export const globCovers = (pattern: string, path: string): boolean => toRe(pattern).test(path);

/** Glob-vs-glob clash: each side tested against the other; equal patterns always clash. */
export function globsClash(a: string, b: string): boolean {
  if (a === b) return true;
  return toRe(a).test(b) || toRe(b).test(a);
}

/** Does any pattern in A clash with any in B? (parallel-task path-overlap test) */
export function pathsOverlap(a: string[], b: string[]): boolean {
  return a.some((p) => b.some((q) => globsClash(p, q)));
}
