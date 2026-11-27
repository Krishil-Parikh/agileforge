// Memory, graph, dataset and ingestion routes (plan P7-18, P7-23).
//   GET  /projects/:id/ingest                       last ingestion report
//   POST /projects/:id/ingest                       (re-)run ingestion now
//   GET  /projects/:id/memory/search?q=&k=          hybrid / keyword retrieval
//   GET  /projects/:id/memory/note?path=            one vault note (frontmatter + body)
//   GET  /projects/:id/memory/tree                  vault notes with type/status
//   GET  /projects/:id/memory/private/:agent        an agent's private notes (SME view; agents can't use this)
//   GET  /projects/:id/memory/lint                  zero-LLM vault linter
//   GET  /projects/:id/memory/proposals             promotion requests awaiting review
//   GET  /projects/:id/graph?q= | ?id=&depth= | ?from=&to=    find / neighbours / path
//   GET  /projects/:id/graph/summary                sizes, producer, top hubs
//   POST /internal/projects/:id/memory/propose      worker → promotion (TA §13.4)
//   POST /internal/projects/:id/datasets/query      worker → read-only DuckDB query
// Promotions that need review become a `custom_guidance` approval (keep / supersede / reject) until the Scrum
// Master agent takes that job in P8.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { datasetQuery } from "@agileforge/ingest";
import {
  CodeGraph,
  type Embedder,
  lintVault,
  listNotes,
  MemoryStore,
  Promoter,
  type Proposal,
  parseNote,
  readNoteInfo,
  retrieve,
} from "@agileforge/memory";
import {
  agentPaths,
  ingestReport,
  type LifecycleDriver,
  memoryDbPath,
  type ProjectHub,
  type ProjectRuntime,
  requestApproval,
  vaultDir,
  waitForApproval,
} from "@agileforge/orchestrator";
import { parseJson } from "@agileforge/store";
import { z } from "zod";
import { fail, type HttpRouter, json } from "./http.ts";
import type { Who } from "./internal.ts";
import { daemonKernel } from "./kernel.ts";

const ProposalBody = z.object({
  path: z.string().min(4).max(200),
  type: z.string().min(1).max(40),
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(40_000),
  provenance: z.enum([
    "sme_input",
    "ast_extracted",
    "debate_judge",
    "qa_verified",
    "external_web",
    "daemon",
    "agent_claim",
  ]),
  evidence: z.array(z.string()).optional(),
  supersedes: z.string().optional(),
  task: z.string().optional(),
});

export function memoryRoutes(
  r: HttpRouter,
  ctx: {
    hub: ProjectHub;
    driver: LifecycleDriver;
    embedder?: Embedder;
    who: (req: Request) => Who | undefined;
  },
) {
  const stores = new Map<string, MemoryStore>();
  const store = (rt: ProjectRuntime) => {
    let s = stores.get(rt.id);
    if (!s) {
      s = new MemoryStore(memoryDbPath(rt));
      stores.set(rt.id, s);
    }
    return s;
  };
  const graph = (rt: ProjectRuntime) =>
    daemonKernel()
      .get("graph")
      .load(join(vaultDir(rt), "graph", "graph.json"));
  const promoter = (rt: ProjectRuntime) => new Promoter(vaultDir(rt), store(rt));

  r.get("/projects/:id/ingest", (_q, p) => {
    const rt = ctx.hub.get(p.id!);
    return json({ phase: rt.project.phase, report: ingestReport(rt) });
  });
  r.post("/projects/:id/ingest", async (_q, p) => {
    const rt = ctx.hub.get(p.id!);
    if (rt.project.phase !== "ingesting") return fail(409, "wrong_phase", `project is in ${rt.project.phase}`);
    void ctx.driver.advance(rt).catch((e) =>
      rt.tx(() =>
        rt.emit({
          type: "supervisor.alert",
          payload: { detector: "ingest", severity: "critical", message: String(e) },
        }),
      ),
    );
    return json({ started: true }, 202);
  });

  r.get("/projects/:id/memory/search", async (_q, p, url) => {
    const rt = ctx.hub.get(p.id!);
    const q = url.searchParams.get("q") ?? "";
    if (q.trim().length < 2) return fail(400, "bad_query", "q must be at least 2 characters");
    const g = graph(rt);
    const res = await retrieve(store(rt), q, {
      k: Math.min(30, Number(url.searchParams.get("k") ?? 8)),
      ...(ctx.embedder ? { embedder: ctx.embedder } : {}),
      ...(g ? { graph: g } : {}),
    });
    return json({
      mode: res.mode,
      embedModel: res.embedModel,
      hits: res.hits.map((h) => ({
        path: h.chunk.path,
        heading: h.chunk.heading,
        kind: h.chunk.kind,
        score: h.score,
        text: h.chunk.text,
      })),
    });
  });

  r.get("/projects/:id/memory/note", (_q, p, url) => {
    const rt = ctx.hub.get(p.id!);
    const path = url.searchParams.get("path") ?? "";
    if (!path || path.includes("..")) return fail(400, "bad_path", "path required");
    const f = join(vaultDir(rt), path);
    if (!existsSync(f)) return fail(404, "not_found", path);
    const n = parseNote(readFileSync(f, "utf8"));
    return json({ path, meta: n.meta, body: n.body });
  });

  r.get("/projects/:id/memory/tree", (_q, p) => {
    const rt = ctx.hub.get(p.id!);
    const v = vaultDir(rt);
    if (!existsSync(v)) return json({ notes: [], private: [] });
    const agents = rt.repos.agents.where({ project_id: rt.id }).map((a) => a.id);
    return json({
      notes: listNotes(v).map((path) => {
        const i = readNoteInfo(v, path);
        return { path, id: i.id, type: i.type, status: i.status, title: i.title, lines: i.lines };
      }),
      // Private folders are listed for the SME (counts only here); contents via /memory/private/:agent.
      private: agents.map((id) => {
        const d = agentPaths(rt.id, id).private;
        return { agentId: id, notes: existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".md")).length : 0 };
      }),
    });
  });

  r.get("/projects/:id/memory/private/:agent", (_q, p) => {
    const rt = ctx.hub.get(p.id!);
    const d = agentPaths(rt.id, p.agent!).private;
    if (!existsSync(d)) return json({ notes: [] });
    return json({
      notes: readdirSync(d)
        .filter((f) => f.endsWith(".md"))
        .map((f) => ({
          path: f,
          mtime: statSync(join(d, f)).mtimeMs,
          text: readFileSync(join(d, f), "utf8").slice(0, 20_000),
        })),
    });
  });

  r.get("/projects/:id/memory/lint", (_q, p) => {
    const rt = ctx.hub.get(p.id!);
    return json(existsSync(vaultDir(rt)) ? lintVault(vaultDir(rt)) : []);
  });

  r.get("/projects/:id/memory/proposals", (_q, p) => {
    const rt = ctx.hub.get(p.id!);
    return json(
      rt.store
        .all<{ key: string; value_json: string }>(
          "SELECT key, value_json FROM project_inputs WHERE key LIKE 'proposal:%'",
        )
        .map((row) => ({ approvalId: row.key.slice(9), ...parseJson<Record<string, unknown>>(row.value_json, {}) })),
    );
  });

  r.get("/projects/:id/graph/summary", (_q, p) => {
    const rt = ctx.hub.get(p.id!);
    const g = graph(rt);
    if (!g) return json({ available: false });
    const deg = new Map<string, number>();
    for (const e of g.json.links) for (const id of [e.source, e.target]) deg.set(id, (deg.get(id) ?? 0) + 1);
    const hubs = [...deg]
      .filter(([id]) => g.nodes.get(id)?.kind !== "file")
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([id, d]) => ({ ...g.nodes.get(id)!, degree: d }));
    const communities = new Map<string, number>();
    for (const n of g.nodes.values())
      communities.set(String(n.community ?? "."), (communities.get(String(n.community ?? ".")) ?? 0) + 1);
    return json({
      available: true,
      producer: g.json.producer,
      ...g.size,
      hubs,
      communities: [...communities]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 20)
        .map(([id, size]) => ({ id, size })),
    });
  });

  r.get("/projects/:id/graph", (_q, p, url) => {
    const rt = ctx.hub.get(p.id!);
    const g = graph(rt);
    if (!g) return fail(404, "no_graph", "ingestion has not produced a graph yet");
    const s = url.searchParams;
    if (s.get("from") && s.get("to")) {
      const f = g.nodes.get(s.get("from")!) ?? g.find(s.get("from")!, 1)[0];
      const t = g.nodes.get(s.get("to")!) ?? g.find(s.get("to")!, 1)[0];
      return json({ path: f && t ? g.path(f.id, t.id) : null });
    }
    if (s.get("id")) {
      const n = g.nodes.get(s.get("id")!) ?? g.find(s.get("id")!, 1)[0];
      if (!n) return fail(404, "not_found", s.get("id")!);
      return json({
        node: n,
        neighbours: g.neighbours(n.id, Math.min(3, Number(s.get("depth") ?? 1)), Number(s.get("limit") ?? 40)),
      });
    }
    return json({ nodes: g.find(s.get("q") ?? "", Math.min(50, Number(s.get("limit") ?? 20))) });
  });

  // ---- worker-facing ----
  const guard = (req: Request, projectId: string): Who | Response => {
    const w = ctx.who(req);
    if (!w) return fail(401, "unauthorized", "unknown worker token");
    if (w.projectId !== projectId) return fail(403, "forbidden", "token is for another project");
    return w;
  };

  r.post("/internal/projects/:id/memory/propose", async (req, p) => {
    const w = guard(req, p.id!);
    if (w instanceof Response) return w;
    const rt = ctx.hub.get(p.id!);
    const body = ProposalBody.parse(await req.json());
    // Workers may claim test/code evidence but never SME, judge or daemon provenance.
    const provenance = ["qa_verified", "ast_extracted", "external_web", "agent_claim"].includes(body.provenance)
      ? body.provenance
      : "agent_claim";
    const prop: Proposal = { ...body, provenance, author: w.agentId } as Proposal;
    const out = promoter(rt).propose(prop);
    if (out.status === "needs_review") {
      const a = requestApproval(rt, {
        kind: "custom_guidance",
        agentId: rt.repos.agents.get(w.agentId) ? w.agentId : null,
        title: `Memory: ${body.title}`,
        dedupeKey: `memory:${body.path}`,
        payload: {
          why: `${w.agentId} proposes a ${body.type} note for project memory. ${out.reason}.`,
          diff: body.body.slice(0, 4000),
          options: [
            { id: "supersede", label: out.conflictsWith ? `Accept and supersede ${out.conflictsWith}` : "Accept" },
            { id: "keep", label: "Keep the existing note" },
            { id: "reject", label: "Reject" },
          ],
          ...(body.evidence?.length ? { evidence: body.evidence } : {}),
          ...(body.task ? { taskId: body.task } : {}),
          reversible: true,
        },
      });
      rt.tx(() =>
        rt.store.run("INSERT OR REPLACE INTO project_inputs (key, value_json) VALUES ($k, $v)", {
          k: `proposal:${a.id}`,
          v: JSON.stringify({ proposal: prop, conflictsWith: out.conflictsWith }),
        }),
      );
      void waitForApproval(rt, a.id).then((d) => {
        const choice = (d.response?.option as string | undefined) ?? (d.status === "approved" ? "supersede" : "reject");
        const decision = choice === "keep" ? "keep" : choice === "supersede" ? "supersede" : "reject";
        promoter(rt).review(prop, decision, out.conflictsWith || undefined);
        rt.tx(() => rt.store.run("DELETE FROM project_inputs WHERE key=$k", { k: `proposal:${a.id}` }));
      });
      return json({ ...out, approvalId: a.id });
    }
    return json(out);
  });

  r.post("/internal/projects/:id/datasets/query", async (req, p) => {
    const w = guard(req, p.id!);
    if (w instanceof Response) return w;
    const rt = ctx.hub.get(p.id!);
    const { dataset, sql } = z.object({ dataset: z.string(), sql: z.string().max(20_000) }).parse(await req.json());
    const report = ingestReport(rt);
    const source = report?.datasets.find((d) => d.name === dataset);
    if (!source)
      return fail(404, "unknown_dataset", `known: ${report?.datasets.map((d) => d.name).join(", ") || "none"}`);
    const note = parseNote(readFileSync(join(vaultDir(rt), source.note), "utf8"));
    const rel = String(note.meta?.source ?? "");
    const file = /^[A-Za-z]:|^\//.test(rel) ? rel : join(rt.project.repo_path, rel);
    try {
      return json(await datasetQuery(file, sql));
    } catch (e) {
      return fail(400, "query_failed", String(e instanceof Error ? e.message : e));
    }
  });

  return {
    close: () => {
      for (const s of stores.values()) s.close();
    },
  };
}
