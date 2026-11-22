// Port of graphify/ids.py: canonical node ids. `make_id(*parts)` joins parts with "_" after stripping stray
// "_"/"." from each part's edges, then `normalize_id` casefolds + NFKC-normalises to a fixpoint and collapses
// every run of non-word characters to "_". File stems keep every path segment (docs/v1/api/README.md →
// docs_v1_api_readme) so same-named files in different directories never collide.

const cache = new Map<string, string>();

export function normalizeId(s: string): string {
  const hit = cache.get(s);
  if (hit !== undefined) return hit;
  let cur = s;
  for (let i = 0; i < 8; i++) {
    const next = cur.toLowerCase().normalize("NFKC");
    if (next === cur) break;
    cur = next;
  }
  const out = cur
    .replace(/[^\p{L}\p{N}_]+/gu, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  if (cache.size > 200_000) cache.clear();
  cache.set(s, out);
  return out;
}

export function makeId(...parts: Array<string | undefined | null>): string {
  return normalizeId(
    parts
      .filter((p): p is string => !!p)
      .map((p) => p.replace(/^[_.]+|[_.]+$/g, ""))
      .join("_"),
  );
}

/** File stem used as the id prefix: full repo-relative path without the extension. */
export function fileStem(relPath: string): string {
  const p = relPath.replace(/\\/g, "/");
  const dot = p.lastIndexOf(".");
  const slash = p.lastIndexOf("/");
  return dot > slash + 0 && dot > 0 ? p.slice(0, dot) : p;
}
