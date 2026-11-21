import { isAbsolute, relative, resolve, sep } from "node:path";
import { isInside } from "@agileforge/sandbox";
import { ToolError } from "./types.ts";

/** Resolves a model-supplied path inside the workspace; rejects escapes. */
export function resolveIn(root: string, p: string): string {
  const abs = isAbsolute(p) ? resolve(p) : resolve(root, p);
  if (!isInside(root, abs)) throw new ToolError(`path escapes the workspace: ${p}`);
  return abs;
}

/** Workspace-relative path with forward slashes. */
export const rel = (root: string, abs: string) => relative(root, abs).split(sep).join("/") || ".";
