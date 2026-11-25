// QA-first acceptance lane + oracle protection (plan P9-08; TA §19.1, §16.7): the QA agent writes one test
// file per REQ under `qa/acceptance/` BEFORE the developer's task merges; each criterion gets a named test that
// carries the REQ id. Editing an existing expectations file is an ORACLE CHANGE: assertion lines lost or
// changed answer `ask` from this hook, and the worker raises it as a `test_oracle_change` approval. Placed in
// `agents` (role behaviour) so apps/worker can import it under §6.3.
import type { HookDecision, ToolCallInfo } from "@agileforge/harness";

export const ACCEPTANCE_DIR = "qa/acceptance";
export const acceptancePath = (reqId: string): string => `${ACCEPTANCE_DIR}/${reqId.toUpperCase()}.test.ts`;

/** A scaffolded acceptance file: one named todo per criterion, tagged with the REQ id. The QA agent
 * replaces each todo with a real assertion against the public interface before the dev task merges. */
export function scaffoldAcceptance(reqId: string, title: string, criteria: string[]): string {
  const req = reqId.toUpperCase().replace(/^REQ-?/, "");
  const cases = criteria.map((c) => `test.todo("REQ-${req} ${title}: ${c}");`);
  return `// Acceptance tests for REQ-${req}: ${title}\nimport { test } from "bun:test";\n\n${cases.join("\n")}\n`;
}

const ASSERTION = /(?:\bexpect\s*\(|\bassert\s|assert\.|should\(|\btoMatch\b|toBe\()/g;

export interface OracleDiff {
  assertionsBefore: number;
  assertionsAfter: number;
  weakened: boolean;
}

/** Count assertion-bearing lines and compare; weakened = fewer assertions or a changed assertion line. */
export function detectOracleChange(before: string, after: string): OracleDiff {
  const lines = (src: string): string[] => src.split("\n").filter((l) => ASSERTION.test(l));
  const b = lines(before);
  const a = new Set(lines(after));
  const lost = b.filter((l) => !a.has(l));
  const counts = (src: string) => (src.match(ASSERTION) ?? []).length;
  return {
    assertionsBefore: counts(before),
    assertionsAfter: counts(after),
    weakened: before.trim() !== "" && lost.length > 0,
  };
}

const isTestFile = (p: string): boolean => /(^|\/)(qa\/acceptance\/|tests?\/|e2e\/)|\.(test|spec)\.[mtj]sx?$/.test(p);

/**
 * beforeTool hook: an edit/write to a test file whose incoming content drops or changes existing assertion
 * lines answers `ask` with a test_oracle_change reason. New files and test-adding edits pass through.
 * `read` is injected (the worktree) so this module stays fs-free and testable.
 */
export function oracleGuard(
  read: (path: string) => string | null,
  o: { ignoreWhenNoExisting?: boolean } = {},
): (c: ToolCallInfo) => HookDecision {
  return (c) => {
    if (c.tool !== "edit" && c.tool !== "write" && c.tool !== "apply_patch") return { action: "allow" };
    const args = (c.args ?? {}) as Record<string, unknown>;
    const path = String(args.path ?? args.file ?? "");
    if (!path || !isTestFile(path)) return { action: "allow" };
    const existing = read(path);
    if (existing === null) return { action: "allow" };
    const incoming = String(args.content ?? args.newText ?? args.patch ?? "");
    if (!incoming) return { action: "allow" };
    // For `edit`/`apply_patch` the incoming fragment isn't the whole file; treat any assertion line in the
    // removed side as weakening (conservative). For `write`, diff full contents.
    const d =
      c.tool === "write"
        ? detectOracleChange(existing, incoming)
        : {
            ...detectOracleChange(existing, `${existing}\n${incoming}`),
            weakened: /^[- ].*(expect|assert)/im.test(incoming) && !/(^|\n)\+.*(expect|assert)/.test(incoming),
          };
    if (!d.weakened) return { action: "allow" };
    if (o.ignoreWhenNoExisting) return { action: "allow" };
    return {
      action: "ask",
      reason: `test_oracle_change: ${path} loses/changes ${d.assertionsBefore - d.assertionsAfter || 1} assertion(s) — QA must not weaken an oracle without approval`,
    };
  };
}
