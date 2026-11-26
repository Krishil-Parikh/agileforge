// Local stand-ins for the oh-my-pi helpers the adapted LSP files import.
// - isFsError / isEnoent / isEexist: copied from can1357/oh-my-pi@2843591798:packages/utils/src/fs-error.ts (unchanged).
// - specialFileKind: copied from packages/coding-agent/src/tools/path-utils.ts (unchanged).
// - formatPathRelativeToCwd: the plain-path branch of path-utils' version (no internal-URL router / `~` expansion,
//   which AgileForge does not have).
// - logger: pi-utils' logger replaced by a silent sink (worker stdout is not a log channel).
import type * as fs from "node:fs";
import * as path from "node:path";

export interface FsError extends Error {
  code: string;
  errno?: number;
  syscall?: string;
  path?: string;
}

export function isFsError(err: unknown): err is FsError {
  return err instanceof Error && "code" in err && typeof (err as FsError).code === "string";
}
export const isEnoent = (err: unknown): err is FsError => isFsError(err) && err.code === "ENOENT";
export const isEexist = (err: unknown): err is FsError => isFsError(err) && err.code === "EEXIST";

export function specialFileKind(stat: fs.Stats): string | undefined {
  if (stat.isFile() || stat.isDirectory()) return undefined;
  if (stat.isCharacterDevice()) return "character device";
  if (stat.isBlockDevice()) return "block device";
  if (stat.isFIFO()) return "FIFO";
  if (stat.isSocket()) return "socket";
  return "special file";
}

export function formatPathRelativeToCwd(filePath: string, cwd: string): string {
  const resolvedCwd = path.resolve(cwd);
  const resolvedPath = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(cwd, filePath);
  const relative = path.relative(resolvedCwd, resolvedPath);
  const isWithinCwd = relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  return (isWithinCwd ? relative || "." : resolvedPath).split(path.sep).join("/");
}

export const logger = {
  debug: (..._a: unknown[]) => {},
  warn: (..._a: unknown[]) => {},
  error: (..._a: unknown[]) => {},
};
