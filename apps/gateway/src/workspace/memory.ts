// The team's memory as a graph for the web app: vault notes are nodes, the links between them (and shared folders) are
// edges; each agent's private notes are a scope of their own. Owner: apps/gateway.
import type { DaemonClient } from "@agileforge/events";

interface TreeNote {
  path: string;
  type?: string;
  status?: string;
  title?: string;
}
interface Tree {
  notes: TreeNote[];
  private: { agentId: string; notes: number }[];
}
interface Note {
  meta: Record<string, unknown>;
  body: string;
}

const time = (v: unknown): number => {
  const t = typeof v === "number" ? v : Date.parse(String(v ?? ""));
  return Number.isFinite(t) ? t / 1000 : 0;
};

const node = (id: string, kind: string, name: string, text: string, meta: Record<string, unknown> = {}) => {
  const created = time(meta.created ?? meta.created_at ?? meta.date);
  const updated = time(meta.updated ?? meta.updated_at) || created;
  return {
    id,
    kind,
    name,
    text: text.slice(0, 1200),
    tags: Array.isArray(meta.tags) ? meta.tags.map(String) : [],
    owner: typeof meta.owner === "string" ? meta.owner : null,
    importance: 0.5,
    mentions: 0,
    created,
    updated,
    validFrom: created,
    validTo: meta.status === "superseded" ? updated : null,
    supersededBy: typeof meta.superseded_by === "string" ? meta.superseded_by : null,
  };
};
type Node = ReturnType<typeof node> & { degree?: number };
interface Edge {
  source: string;
  relation: string;
  target: string;
  weight: number;
  note: string;
  owner: null;
  validTo: null;
}

export async function memoryGraph(client: DaemonClient, projectId: string, scope: string, limit: number) {
  const base = `/projects/${encodeURIComponent(projectId)}/memory`;
  const tree = await client.get<Tree>(`${base}/tree`);
  const agents = tree.private.filter((p) => p.notes > 0).map((p) => p.agentId);
  const overview = {
    project: { nodes: tree.notes.length },
    agents: Object.fromEntries(tree.private.map((p) => [p.agentId, { nodes: p.notes }])),
  };
  if (scope !== "project") {
    const { notes } = await client.get<{ notes: { path: string; mtime: number; text: string }[] }>(
      `${base}/private/${encodeURIComponent(scope)}`,
    );
    const nodes = notes.map((n) =>
      node(n.path, "note", n.path.replace(/\.md$/, ""), n.text, { created: n.mtime, owner: scope }),
    );
    return { available: true, scope, nodes, edges: [], stats: { nodes: nodes.length, edges: 0 }, agents, overview };
  }

  const picked = tree.notes.slice(0, Math.min(limit, 200));
  const read = await Promise.all(
    picked.map((n) =>
      client
        .get<Note>(`${base}/note?path=${encodeURIComponent(n.path)}`)
        .then((note) => ({ n, note }))
        .catch(() => ({ n, note: { meta: {}, body: "" } as Note })),
    ),
  );
  const nodes: Node[] = read.map(({ n, note }) =>
    node(n.path, n.type ?? "note", n.title || n.path, note.body, {
      ...note.meta,
      ...(n.status ? { status: n.status } : {}),
    }),
  );
  const edges = linkNotes(read.map(({ n, note }) => ({ path: n.path, body: note.body })));
  for (const x of nodes) x.degree = edges.filter((e) => e.source === x.id || e.target === x.id).length;
  const stats = { nodes: nodes.length, edges: edges.length, replaced: nodes.filter((x) => x.validTo).length };
  return { available: nodes.length > 0, scope, nodes, edges, stats, agents, overview };
}

/** `[[wiki links]]`, `](relative.md)` links, and each folder's notes tied to its first note. */
export function linkNotes(notes: { path: string; body: string }[]): Edge[] {
  const byStem = new Map(notes.map((n) => [n.path.split("/").at(-1)!.replace(/\.md$/, "").toLowerCase(), n.path]));
  const seen = new Set<string>();
  const edges: Edge[] = [];
  const add = (source: string, target: string | undefined, relation: string, weight: number) => {
    if (!target || target === source || seen.has(`${source}|${target}`) || seen.has(`${target}|${source}`)) return;
    seen.add(`${source}|${target}`);
    edges.push({ source, relation, target, weight, note: "", owner: null, validTo: null });
  };
  for (const n of notes)
    for (const m of n.body.matchAll(/\[\[([^\]|#]+)|\]\(([^)\s]+\.md)/g)) {
      const stem = (m[1] ?? m[2])!.split("/").at(-1)!.replace(/\.md$/, "").trim().toLowerCase();
      add(n.path, byStem.get(stem), "links to", 1);
    }
  const first = new Map<string, string>();
  for (const n of notes) {
    const dir = n.path.split("/").slice(0, -1).join("/");
    const head = first.get(dir);
    if (head) add(n.path, head, "same folder", 0.3);
    else first.set(dir, n.path);
  }
  return edges;
}

export async function memorySearch(client: DaemonClient, projectId: string, scope: string, q: string, k: number) {
  const base = `/projects/${encodeURIComponent(projectId)}/memory`;
  if (scope !== "project") {
    const all = await memoryGraph(client, projectId, scope, 500);
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = all.nodes
      .map((n) => ({ n, score: words.filter((w) => `${n.name} ${n.text}`.toLowerCase().includes(w)).length }))
      .filter((h) => h.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
    return { hits: hits.map(({ n, score }) => ({ ...n, score: score / words.length, signals: { via: "match" } })) };
  }
  const res = await client.get<{
    hits: { path: string; heading: string; kind: string; score: number; text: string }[];
  }>(`${base}/search?q=${encodeURIComponent(q)}&k=${k}`);
  return {
    hits: res.hits.map((h) => ({
      ...node(h.path, h.kind, h.heading || h.path, h.text),
      score: h.score,
      signals: { via: "match" },
    })),
  };
}
