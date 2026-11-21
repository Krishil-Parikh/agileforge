import { rel } from "./paths.ts";
import { type ToolContext, ToolError } from "./types.ts";

/** Sandbox policy + caller write gate (leases, task scope) checked before any fs write. */
export function guardWrite(ctx: ToolContext, abs: string): void {
  if (!ctx.sandbox.canWrite(abs)) throw new ToolError(`write denied by sandbox policy: ${rel(ctx.root, abs)}`);
  const reason = ctx.checkWrite?.(abs);
  if (reason) throw new ToolError(`write denied: ${reason}`);
}
