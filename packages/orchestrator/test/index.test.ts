import { expect, test } from "bun:test";
import { PACKAGE_NAME } from "../src/index.ts";

test("front door loads", () => {
  expect(PACKAGE_NAME).toBe("@agileforge/orchestrator");
});
