import { isAbsolute, relative, resolve } from "node:path";

/** True if `p` is `root` or inside it (no `..` escape), comparing case-insensitively on Windows. */
export function isInside(root: string, p: string): boolean {
  const norm = (x: string) => (process.platform === "win32" ? resolve(x).toLowerCase() : resolve(x));
  const rel = relative(norm(root), norm(p));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
