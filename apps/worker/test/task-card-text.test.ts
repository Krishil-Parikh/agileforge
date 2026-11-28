// Live-run fix: the task prompt states how QA runs the gate and forbids machine-absolute paths.
import { expect, test } from "bun:test";
import { taskCardText } from "../src/agent.ts";

const base = {
  taskId: "T-001",
  title: "seed import",
  branch: "af/T-001",
  allowedPaths: ["backend/seed.py"],
  acceptance: ["imports the seed"],
  reqIds: ["REQ-005"],
};

test("the QA gate command is spelled out; absolute paths are ruled out", () => {
  const txt = taskCardText({ ...base, specYaml: "id: T-001\ntest_command: pytest tests/test_seed.py\n" } as never);
  expect(txt).toContain("QA gate: `pytest tests/test_seed.py` runs exactly as written from the workspace root");
  expect(txt).toContain("never absolute paths");
  const none = taskCardText({ ...base, specYaml: "id: T-001\n" } as never);
  expect(none).not.toContain("QA gate");
});
