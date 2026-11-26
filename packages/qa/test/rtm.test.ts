// P11-01: the RTM rebuilds from git alone (trailers + test files at the ref) and folds in a test run.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "@agileforge/gitops";
import { buildRtm, renderRtm } from "../src/index.ts";

const commit = (repo: string, file: string, text: string, msg: string) => {
  mkdirSync(join(repo, file, ".."), { recursive: true });
  writeFileSync(join(repo, file), text);
  git(repo, ["add", "-A"]);
  git(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", msg]);
};

test("REQ → tasks → commits → tests → last result, from trailers and the tree", () => {
  const repo = mkdtempSync(join(tmpdir(), "af-rtm-"));
  git(repo, ["init", "-q"]);
  commit(
    repo,
    "src/orders.ts",
    "export const create = () => 201;\n",
    "feat(T-001): orders\n\nAgent: dev-01\nTask: T-001\nReqs: REQ-001",
  );
  commit(
    repo,
    "src/count.ts",
    "export const n = 0;\n",
    "feat(T-002): count\n\nAgent: dev-01\nTask: T-002\nReqs: REQ-002, REQ-001",
  );
  commit(
    repo,
    "qa/acceptance/REQ-001.test.ts",
    "test('REQ-001 create', () => {});\n",
    "test(T-901): acc\n\nTask: T-901\nReqs: REQ-001",
  );
  commit(repo, "README.md", "REQ-002 is mentioned in docs only\n", "docs: readme");
  const rows = buildRtm({
    repo,
    ref: "HEAD",
    reqIds: ["REQ-001", "REQ-002", "REQ-003"],
    run: [{ id: "qa/acceptance/REQ-001.test.ts > REQ-001 create", status: "passed" }],
  });
  const [r1, r2, r3] = rows;
  expect(r1).toMatchObject({
    req: "REQ-001",
    tasks: ["T-001", "T-002", "T-901"],
    testFiles: ["qa/acceptance/REQ-001.test.ts"],
    status: "passing",
  });
  expect(r1!.commits).toHaveLength(3);
  expect(r2).toMatchObject({ req: "REQ-002", tasks: ["T-002"], testFiles: [], status: "untested" }); // README is not a test
  expect(r3).toMatchObject({ req: "REQ-003", tasks: [], status: "unimplemented" });
  const failing = buildRtm({
    repo,
    ref: "HEAD",
    reqIds: ["REQ-001"],
    run: [{ id: "REQ-001 create", status: "failed" }],
  });
  expect(failing[0]!.status).toBe("failing");
  expect(renderRtm(rows)).toContain("| REQ-001 | T-001, T-002, T-901 |");
});
