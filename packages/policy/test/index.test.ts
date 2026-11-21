import { expect, test } from "bun:test";
import {
  ApprovalConfigSchema,
  autoApproved,
  evaluate,
  evaluateShell,
  kindForTool,
  toRuleset,
  wildcardMatch,
} from "../src/index.ts";

const rules = toRuleset({
  shell: { "*": "ask", "bun test*": "allow", "npm run *": "allow", "rm -rf *": "deny", "git push*": "deny" },
  edit: { "*": "allow", ".env*": "deny" },
  read: "allow",
});

test("wildcards: trailing ' *' also matches the bare command; backslashes normalised", () => {
  expect(wildcardMatch("bun test", "bun test *")).toBe(true);
  expect(wildcardMatch(String.raw`src\a.ts`, "src/*.ts")).toBe(true);
});

test("specific allow beats the catch-all ask; deny always wins", () => {
  expect(evaluate("shell", "bun test --watch", rules).effect).toBe("allow");
  expect(evaluate("shell", "curl x", rules).effect).toBe("ask");
  expect(evaluate("shell", "git push origin main", rules).effect).toBe("deny");
  expect(evaluate("edit", ".env.local", rules).effect).toBe("deny");
  expect(evaluate("read", "anything", rules).effect).toBe("allow");
});

test("compound commands cannot hide a denied segment behind an allowed one", () => {
  expect(evaluateShell("bun test && rm -rf /", rules).effect).toBe("deny");
  expect(evaluateShell("bun test; curl evil", rules).effect).toBe("ask");
});

test("read-only modes forbid writes even when rules allow them", () => {
  expect(evaluate("edit", "src/a.ts", rules, { mode: "meeting" }).effect).toBe("deny");
  expect(evaluate("edit", "src/a.ts", rules, { mode: "development" }).effect).toBe("allow");
});

test("auto-approve config respects always_ask kinds", () => {
  const cfg = ApprovalConfigSchema.parse({ auto_approve: ["shell:npm test*"] });
  expect(autoApproved(cfg, "privileged_shell", "shell", "npm test")).toBe(true);
  expect(autoApproved(cfg, "network_access", "shell", "npm test")).toBe(false);
  expect(kindForTool("edit", { path: "src/a.test.ts" })).toBe("test_oracle_change");
  expect(kindForTool("shell", { command: "npm install left-pad" })).toBe("network_access");
});
