import { expect, test } from "bun:test";
import { evaluate } from "../src/permissions.ts";

test("permission evaluation: deny wins, most specific match otherwise", () => {
  const rules = { "*": "ask", "bun test*": "allow", "rm -rf *": "deny", "git push*": "deny" } as const;
  expect(evaluate(rules, "bun test --watch")).toBe("allow");
  expect(evaluate(rules, "rm -rf /")).toBe("deny");
  expect(evaluate(rules, "curl example.com")).toBe("ask");
  expect(evaluate(undefined, "anything")).toBe("allow");
});
