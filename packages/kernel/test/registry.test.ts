// P12-15: provide / inject / pend / swap cascade / remove / inventory.
import { expect, test } from "bun:test";
import { Kernel, namedRegistry, type Plugin, type Sandbox } from "../src/index.ts";

const fakeSandbox = (kind: Sandbox["kind"]): Sandbox =>
  ({
    kind,
    policy: { writable: [], denyRead: [], network: "none" },
    canWrite: () => true,
    spawn: () => ({
      pid: 1,
      exited: Promise.resolve({ exitCode: 0, stdout: kind, stderr: "", timedOut: false, durationMs: 0 }),
      kill() {},
    }),
    run: async () => ({ exitCode: 0, stdout: kind, stderr: "", timedOut: false, durationMs: 0 }),
  }) as Sandbox;

const sandbox = (kind: Sandbox["kind"]): Plugin<"sandbox"> => ({
  name: `sandbox-${kind}`,
  provides: "sandbox",
  apply: () => fakeSandbox(kind),
});

test("a consumer pends until its injection exists, then applies", () => {
  const k = new Kernel();
  k.plugin({
    name: "shell",
    provides: "shell",
    inject: ["sandbox"],
    apply: (c) => ({ sandboxKind: c.get("sandbox").kind, spawn: () => ({}) as never, run: () => ({}) as never }),
  });
  expect(k.has("shell")).toBe(false);
  expect(() => k.get("shell")).toThrow(/waiting for sandbox/);
  k.plugin(sandbox("none"));
  expect(k.get("shell").sandboxKind).toBe("none");
});

test("swapping the sandbox re-applies everything that injects it, dependants disposed first", () => {
  const k = new Kernel();
  const log: string[] = [];
  for (const key of ["shell", "pty", "lsp"] as const)
    k.plugin({
      name: key,
      provides: key,
      inject: ["sandbox"],
      apply: (c) => {
        log.push(`apply ${key} on ${c.get("sandbox").kind}`);
        return { sandboxKind: c.get("sandbox").kind } as never;
      },
      dispose: () => log.push(`dispose ${key}`),
    });
  k.plugin(sandbox("none"));
  log.length = 0;
  k.swap(sandbox("srt"));
  expect(log).toEqual([
    "dispose shell",
    "dispose pty",
    "dispose lsp",
    "apply shell on srt",
    "apply pty on srt",
    "apply lsp on srt",
  ]);
  expect([k.get("shell").sandboxKind, k.get("pty").sandboxKind, k.get("lsp").sandboxKind]).toEqual([
    "srt",
    "srt",
    "srt",
  ]);
  expect(k.providerOf("sandbox")).toBe("sandbox-srt");
  expect(k.inventory().find((r) => r.name === "shell")).toMatchObject({ active: true, generation: 2 });
});

test("cascades are transitive; removing a provider pends its dependants", () => {
  const k = new Kernel();
  k.plugin(sandbox("none"));
  k.plugin({
    name: "shell",
    provides: "shell",
    inject: ["sandbox"],
    apply: (c) => ({ sandboxKind: c.get("sandbox").kind }) as never,
  });
  k.plugin({
    name: "pty",
    provides: "pty",
    inject: ["shell"],
    apply: (c) => ({ sandboxKind: c.get("shell").sandboxKind }) as never,
  });
  k.swap(sandbox("docker"));
  expect(k.get("pty").sandboxKind).toBe("docker");
  k.remove("sandbox-docker");
  expect([k.has("sandbox"), k.has("shell"), k.has("pty")]).toEqual([false, false, false]);
  k.plugin(sandbox("none"));
  expect(k.get("pty").sandboxKind).toBe("none");
});

test("two providers for one key need swap; duplicate names and empty provides are errors", () => {
  const k = new Kernel();
  k.plugin(sandbox("none"));
  expect(() => k.plugin(sandbox("srt"))).toThrow(/use swap/);
  expect(() => k.plugin(sandbox("none"))).toThrow(/already registered/);
  expect(() => k.plugin({ name: "bad", provides: "lsp", apply: () => undefined })).toThrow(/returned nothing/);
  const changes: Array<[string, string | null]> = [];
  k.onChange((key, by) => changes.push([key, by]));
  k.dispose();
  expect(changes).toEqual([["sandbox", null]]);
});

test("named registry for many-provider keys", () => {
  const r = namedRegistry<number>();
  r.register("a", 1);
  r.register("b", 2);
  expect([r.get("a"), r.get("z"), r.names()]).toEqual([1, undefined, ["a", "b"]]);
});
