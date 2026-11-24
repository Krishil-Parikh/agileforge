// Meetings API (P8-20 support): thread read from the A2A row, list surfaces the kickoff thread, interject queue.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectHub } from "@agileforge/orchestrator";
import { HttpRouter } from "../src/http.ts";
import { type MeetingDeps, meetingRoutes } from "../src/index.ts";

function setup() {
  const home = mkdtempSync(join(tmpdir(), "af-mtg-"));
  const hub = new ProjectHub(home);
  const rt = hub.create({
    name: "m",
    problemStatement: "x",
    sourceType: "greenfield",
    sourceUri: null,
    workspaceMode: "isolated",
  });
  const r = new HttpRouter();
  const deps: MeetingDeps = { getRt: (id) => hub.get(id) };
  meetingRoutes(r, deps);
  const call = (method: string, path: string, body?: unknown) =>
    r.handle(new Request(`http://x${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }));
  return { rt, call };
}

const turn = (speaker: string, round: number) => ({
  key: `${round}/-/${speaker}`,
  round,
  speaker,
  text: `hi from ${speaker}`,
  evidence: [],
  ts: round,
});

test("kickoff thread appears without a meetings row; turns round-trip; interject queues to the vault file", async () => {
  const { rt, call } = setup();
  expect((await call("GET", `/projects/${rt.id}/meetings/kickoff`))!.status).toBe(404);

  rt.repos.a2aTasks.insert({
    task_id: "mtg-kickoff",
    project_id: rt.id,
    context_id: "kickoff",
    sender: "orchestrator",
    receiver: "meeting-room",
    state: "working",
    messages_json: JSON.stringify([turn("sm-01", 0), turn("dev-1", 1)]),
    artifacts_json: "[]",
    reference_task_ids_json: "[]",
    created_at: 1,
    updated_at: 1,
  });

  let res = await call("GET", `/projects/${rt.id}/meetings`);
  const list = (await res!.json()) as { data: { id: string; turns: number }[] };
  expect(list.data.map((m) => [m.id, m.turns])).toEqual([["kickoff", 2]]);

  res = await call("GET", `/projects/${rt.id}/meetings/kickoff`);
  const body = (await res!.json()) as { data: { participants: string[]; turns: { speaker: string }[] } };
  expect(body.data.participants).toEqual(["sm-01", "dev-1"]);

  res = await call("POST", `/projects/${rt.id}/meetings/kickoff/interject`, { text: "budget is capped at 4k" });
  expect(res!.status).toBe(202);
  const file = join(rt.project.repo_path, ".team-memory", "meetings", "kickoff.interject");
  expect(existsSync(file)).toBe(true);
  expect(readFileSync(file, "utf8")).toContain("budget is capped at 4k");

  res = await call("POST", `/projects/${rt.id}/meetings/kickoff/interject`, { text: "  " });
  expect(res!.status).toBe(404);
  expect((await call("POST", `/projects/${rt.id}/meetings/ghost/interject`, { text: "x" }))!.status).toBe(404);
});
