// Live-run fix: `agileforge approve <id>` posted `response: null` and the daemon answered 400 on every approve.
import { expect, test } from "bun:test";
import { commandSpec } from "@agileforge/events";
import { Resolve } from "../src/internal.ts";

test("the CLI's approve/reject bodies are accepted by the approval route schema", async () => {
  for (const verb of ["approve", "reject"]) {
    const spec = commandSpec(verb)!;
    for (const args of [["apr_1"], ["apr_1", "looks", "good"]]) {
      let body: unknown;
      const client = {
        post: async (_p: string, b: unknown) => {
          body = b;
          return {};
        },
      } as never;
      await spec.run!(client, "prj_1", args);
      expect(Resolve.safeParse(body).success).toBe(true);
    }
  }
});
