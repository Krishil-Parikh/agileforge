import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectHub, projectState } from "../src/index.ts";

test("hub creates, lists and reopens projects; state snapshot is consistent", () => {
  const home = mkdtempSync(join(tmpdir(), "af-hub-"));
  const hub = new ProjectHub(home);
  const rt = hub.create({
    name: "todo",
    problemStatement: "a todo cli",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  expect(hub.ids()).toEqual([rt.id]);
  const s = projectState(rt);
  expect(s.project.badge).toBe("SETUP");
  expect(s.lastSeq).toBe(1);
  hub.closeAll();
  const hub2 = new ProjectHub(home);
  expect(hub2.get(rt.id).project.name).toBe("todo");
  expect(hub2.get(rt.id).log.after(rt.id, 0)[0]?.type).toBe("project.created");
  hub2.closeAll();
});

import { requestApproval, resolveApproval, runPreflight, waitForApproval } from "../src/index.ts";

const fakeScan = (status: "ok" | "missing") => () => ({
  machine: { os: "x", arch: "x", shell: "sh", cpus: 1, ramGb: 1, diskFreeGb: 1 },
  packageManagers: [],
  freeRamGb: 1,
  checks: [
    {
      id: "git",
      label: "git",
      needed: "any",
      found: "git",
      version: "2.50",
      status: "ok" as const,
      neededBy: ["core"],
      installable: false,
    },
    {
      id: "docker",
      label: "docker",
      needed: "any",
      found: status === "ok" ? "docker" : null,
      version: null,
      status,
      neededBy: ["stack:docker"],
      installable: true,
    },
  ],
});

test("approvals: request → wait → resolve; dedupe keeps one open card", async () => {
  const home = mkdtempSync(join(tmpdir(), "af-apr-"));
  const rt = new ProjectHub(home).create({
    name: "a",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  const a = requestApproval(rt, {
    kind: "privileged_shell",
    title: "run curl",
    payload: { command: "curl x" },
    dedupeKey: "k",
  });
  expect(requestApproval(rt, { kind: "privileged_shell", title: "again", payload: {}, dedupeKey: "k" }).id).toBe(a.id);
  const wait = waitForApproval(rt, a.id);
  resolveApproval(rt, a.id, { status: "approved", response: null });
  expect((await wait).status).toBe("approved");
  expect(() => resolveApproval(rt, a.id, { status: "rejected", response: null })).toThrow(/already/);
});

test("preflight: a skipped missing tool becomes a degraded mode, never a failure", async () => {
  const home = mkdtempSync(join(tmpdir(), "af-pre-"));
  const rt = new ProjectHub(home).create({
    name: "p",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  const run = runPreflight(rt, { scanFn: fakeScan("missing") as never });
  await Bun.sleep(20);
  const card = rt.repos.pendingApprovals(rt.id)[0]!;
  expect(card.kind).toBe("env_install");
  // reversibility is OS-specific (the Linux get.docker.com script has no undo), so only shape is asserted here.
  expect(JSON.parse(card.payload_json)).toMatchObject({ tool: "docker", reversible: expect.any(Boolean) });
  resolveApproval(rt, card.id, { status: "skipped", response: { option: "skip" } });
  const r = await run;
  expect(r.degraded).toEqual(["no_docker"]);
  expect(JSON.parse(rt.project.degraded_modes_json)).toEqual(["no_docker"]);
  const types = rt.log.after(rt.id, 0).map((e) => e.type);
  expect(types).toEqual(
    expect.arrayContaining([
      "env.scan_completed",
      "env.missing",
      "approval.requested",
      "approval.resolved",
      "env.degraded",
    ]),
  );
});
