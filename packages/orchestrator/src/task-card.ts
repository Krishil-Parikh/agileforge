// Task card (TA §16.1).
import { parse as parseYaml, stringify } from "yaml";
import { z } from "zod";

export const TaskCardSchema = z.object({
  id: z.string().regex(/^T-\d+$/, "task ids look like T-014"),
  title: z.string().min(3),
  req_ids: z.array(z.string()).default([]),
  lane: z.enum(["frontend", "backend", "data", "infra", "fullstack", "qa"]).default("fullstack"),
  depends_on: z.array(z.string()).default([]),
  contracts: z.array(z.string()).default([]),
  allowed_paths: z.array(z.string()).default([]),
  acceptance: z.array(z.string()).default([]),
  estimate: z.enum(["XS", "S", "M", "L", "XL"]).default("M"),
  test_command: z.string().optional(),
});

export type TaskCard = z.infer<typeof TaskCardSchema>;

export function parseTaskCard(text: string): TaskCard {
  return TaskCardSchema.parse(parseYaml(text));
}

export const taskCardYaml = (c: TaskCard) => stringify(c);

export const branchFor = (c: Pick<TaskCard, "id" | "title">) =>
  `af/${c.id}-${c.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40)}`;

/**
 * Paths a task may write: its `allowed_paths` plus the test files its own `test_command` runs. Live run: T-001 was
 * limited to backend/*.py while its gate was `pytest tests/test_seed.py`, so the developer could never create the
 * test the gate needs. Only file-like tokens are added (they contain a "/" or "\" or end in a source extension).
 */
/**
 * Test files the agent may create or change on any task, whatever its allowed_paths say (live run: a 7B scrum
 * master allowed only splitter.py, so the developer could not write the tests the PRD requires). Not part of the
 * path leases: every task claiming tests/** would serialise parallel work.
 */
export const TEST_GLOBS = [
  "tests/**",
  "test/**",
  "**/test_*.py",
  "**/*_test.py",
  "**/*.test.ts",
  "**/*.test.js",
  "**/*.spec.ts",
  "**/*_test.go",
];

export function writablePaths(c: Pick<TaskCard, "allowed_paths" | "test_command">): string[] {
  const out = [...c.allowed_paths];
  for (const tok of (c.test_command ?? "").split(/\s+/)) {
    const p = tok
      .replace(/^["']|["']$/g, "")
      .replace(/\\/g, "/")
      .replace(/::.*$/, "")
      .replace(/^\.\//, "");
    if (!p || p.startsWith("-") || p.startsWith("/") || /^[a-z]:/i.test(p) || p.includes("..")) continue;
    if (!/[/]/.test(p) && !/\.(py|ts|tsx|js|jsx|mjs|go|rs|java|rb)$/.test(p)) continue;
    if (!/(^|\/)(tests?|__tests__|spec)(\/|$)|(^|\/)test_[^/]+$|[._-](test|spec)\.[a-z]+$/i.test(p)) continue;
    if (!out.includes(p)) out.push(p);
  }
  // pytest needs a root conftest.py / package __init__.py to import the project's own package from the repo root
  // (live run: "No module named 'backend'" twice, then blocked — the developer could not write either file).
  if (/\bpytest\b/.test(c.test_command ?? "")) {
    const dirs = new Set(out.map((p) => p.split("/")[0]!).filter((d) => d && !d.includes("*") && !d.includes(".")));
    for (const p of [
      "conftest.py",
      "pytest.ini",
      ...[...dirs].flatMap((d) => [`${d}/__init__.py`, `${d}/conftest.py`]),
    ])
      if (!out.includes(p)) out.push(p);
  }
  return out;
}
