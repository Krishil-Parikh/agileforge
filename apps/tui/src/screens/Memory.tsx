// Screen 15 Memory explorer (design §6.15): search project memory, read a note with its frontmatter/history,
// browse the vault tree (🔒 private folders per agent), the promotion queue, and the vault linter.
import { createSignal, For, onMount, Show } from "solid-js";
import type { App } from "../app.ts";
import { Badge, EmptyState, KeyHints, Panel } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";

interface TreeNote {
  path: string;
  type: string;
  status: string;
  title: string;
}
interface Tree {
  notes: TreeNote[];
  private: Array<{ agentId: string; notes: number }>;
}
interface Hit {
  path: string;
  heading: string;
  text: string;
  score: number;
}
type Tab = "tree" | "search" | "proposals" | "lint";

/** Vault tree rows grouped by folder, with private agent folders appended (🔒). */
export function treeRows(tree: Tree): Array<{ label: string; path?: string; dim?: boolean }> {
  const rows: Array<{ label: string; path?: string; dim?: boolean }> = [];
  let folder = "";
  for (const n of [...tree.notes].sort((a, b) => a.path.localeCompare(b.path))) {
    const f = n.path.includes("/") ? n.path.slice(0, n.path.lastIndexOf("/")) : "";
    if (f !== folder) {
      folder = f;
      if (f) rows.push({ label: `▾ ${f}/` });
    }
    rows.push({
      label: `${f ? "  " : ""}${n.path.slice(f ? f.length + 1 : 0)}${n.status !== "active" ? ` (${n.status})` : ""}`,
      path: n.path,
      dim: n.status !== "active",
    });
  }
  for (const p of tree.private)
    rows.push({ label: `🔒 private/${p.agentId}/ (${p.notes} notes)`, path: `private:${p.agentId}` });
  return rows;
}

export function Memory(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const [tab, setTab] = createSignal<Tab>("tree");
  const [tree, setTree] = createSignal<Tree>({ notes: [], private: [] });
  const [hits, setHits] = createSignal<Hit[]>([]);
  const [mode, setMode] = createSignal("");
  const [searching, setSearching] = createSignal(false);
  const [sel, setSel] = createSignal(0);
  const [note, setNote] = createSignal<{ title: string; meta: string; body: string } | null>(null);
  const [proposals, setProposals] = createSignal<
    Array<{ approvalId: string; proposal: { title: string; path: string; author: string }; conflictsWith?: string }>
  >([]);
  const [lint, setLint] = createSignal<Array<{ path: string; rule: string; message: string }>>([]);
  const base = () => `/projects/${app.projectId()}`;
  const load = () => {
    if (!app.projectId()) return;
    void app.api
      .get<Tree>(`${base()}/memory/tree`)
      .then(setTree)
      .catch(() => undefined);
    void app.api
      .get<typeof proposals extends () => infer R ? R : never>(`${base()}/memory/proposals`)
      .then(setProposals)
      .catch(() => undefined);
    void app.api
      .get<ReturnType<typeof lint>>(`${base()}/memory/lint`)
      .then(setLint)
      .catch(() => undefined);
  };
  onMount(load);
  const rows = () => treeRows(tree());
  const items = (): number =>
    tab() === "tree"
      ? rows().length
      : tab() === "search"
        ? hits().length
        : tab() === "proposals"
          ? proposals().length
          : lint().length;

  const open = (path?: string) => {
    if (!path) return;
    if (path.startsWith("private:")) {
      void app.api
        .get<{ notes: Array<{ path: string; text: string }> }>(`${base()}/memory/private/${path.slice(8)}`)
        .then((r) =>
          setNote({
            title: `🔒 ${path.slice(8)} (SME view — other agents cannot read this)`,
            meta: "",
            body: r.notes.map((n) => `## ${n.path}\n${n.text}`).join("\n\n") || "(empty)",
          }),
        );
      return;
    }
    void app.api
      .get<{ meta: Record<string, unknown> | null; body: string }>(
        `${base()}/memory/note?path=${encodeURIComponent(path)}`,
      )
      .then((r) =>
        setNote({
          title: path,
          meta: r.meta
            ? Object.entries(r.meta)
                .filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && !v.length))
                .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`)
                .join(" · ")
            : "no frontmatter",
          body: r.body,
        }),
      )
      .catch((e) => app.notify(String(e), "error"));
  };

  registerScreenKeys("memory", (k) => {
    if (searching()) {
      if (k === "escape") setSearching(false);
      return true;
    }
    if (k === "/") {
      setTab("search");
      setSearching(true);
    } else if (k === "1") setTab("tree");
    else if (k === "2") setTab("search");
    else if (k === "3") setTab("proposals");
    else if (k === "4") setTab("lint");
    else if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(items() - 1, s + 1));
    else if (k === "return" || k === "enter") {
      if (tab() === "tree") open(rows()[sel()]?.path);
      else if (tab() === "search") open(hits()[sel()]?.path);
      else if (tab() === "lint") open(lint()[sel()]?.path);
      else if (tab() === "proposals") app.navigate("approvals");
    } else if (k === "r") load();
    else return false;
    return true;
  });

  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title={`Memory · ${tab()}`} width={52}>
        <box flexDirection="row" gap={1}>
          <For each={["tree", "search", "proposals", "lint"] as Tab[]}>
            {(x, i) => (
              <text
                fg={x === tab() ? t().accent : t().muted}
              >{`${i() + 1} ${x}${x === "proposals" && proposals().length ? ` (${proposals().length})` : x === "lint" && lint().length ? ` (${lint().length})` : ""}`}</text>
            )}
          </For>
        </box>
        <Show when={tab() === "search"}>
          <Show
            when={searching()}
            fallback={<text fg={t().muted}>{`/ to search${mode() ? ` · last: ${mode()} mode` : ""}`}</text>}
          >
            <input
              focused
              placeholder="search decisions, contracts, docs, datasets…"
              backgroundColor={t().panel}
              textColor={t().fg}
              onSubmit={(q) => {
                setSearching(false);
                if (q.trim().length < 2) return;
                void app.api
                  .get<{ mode: string; hits: Hit[] }>(`${base()}/memory/search?q=${encodeURIComponent(q)}&k=12`)
                  .then((r) => {
                    setHits(r.hits);
                    setMode(r.mode);
                    setSel(0);
                  })
                  .catch((e) => app.notify(String(e), "error"));
              }}
            />
          </Show>
          <For each={hits()}>
            {(h, i) => (
              <text bg={i() === sel() ? t().selection : undefined} fg={t().fg}>
                {`${h.path} — ${h.heading}`.slice(0, 48)}
              </text>
            )}
          </For>
        </Show>
        <Show when={tab() === "tree"}>
          <Show
            when={rows().length}
            fallback={<EmptyState screen="memory" theme={t()} message="Project memory is built during ingestion." />}
          >
            <For each={rows().slice(Math.max(0, sel() - 20), Math.max(0, sel() - 20) + 40)}>
              {(r) => (
                <text
                  bg={rows().indexOf(r) === sel() ? t().selection : undefined}
                  fg={r.dim ? t().muted : r.path ? t().fg : t().accent}
                >
                  {r.label.slice(0, 48)}
                </text>
              )}
            </For>
          </Show>
        </Show>
        <Show when={tab() === "proposals"}>
          <Show
            when={proposals().length}
            fallback={<EmptyState screen="memory" theme={t()} message="No promotion requests waiting for review." />}
          >
            <For each={proposals()}>
              {(p, i) => (
                <text bg={i() === sel() ? t().selection : undefined} fg={t().fg}>
                  {`${p.proposal.author}: ${p.proposal.title}${p.conflictsWith ? ` ⚔ ${p.conflictsWith}` : ""}`.slice(
                    0,
                    48,
                  )}
                </text>
              )}
            </For>
            <text fg={t().muted}>enter opens Approvals to decide</text>
          </Show>
        </Show>
        <Show when={tab() === "lint"}>
          <Show when={lint().length} fallback={<text fg={t().ok}>✓ vault is clean</text>}>
            <For each={lint()}>
              {(l, i) => (
                <text bg={i() === sel() ? t().selection : undefined} fg={t().warn}>
                  {`${l.rule} ${l.path}`.slice(0, 48)}
                </text>
              )}
            </For>
          </Show>
        </Show>
        <KeyHints
          theme={t()}
          hints={[
            ["/", "search"],
            ["1-4", "tabs"],
            ["enter", "open"],
            ["r", "refresh"],
          ]}
        />
      </Panel>
      <Panel theme={t()} title="Note" flexGrow={1}>
        <Show
          when={note()}
          fallback={<EmptyState screen="memory" theme={t()} message="Select a note and press enter." />}
        >
          {(n: () => { title: string; meta: string; body: string }) => (
            <box flexDirection="column">
              <text fg={t().accent}>{n().title}</text>
              <Show when={n().meta}>
                <box flexDirection="row" gap={1}>
                  <Show when={/status: (superseded|quarantined)/.test(n().meta)}>
                    <Badge theme={t()} text={/status: (\w+)/.exec(n().meta)![1]!} tone="warn" />
                  </Show>
                  <text fg={t().muted}>{n().meta.slice(0, 200)}</text>
                </box>
              </Show>
              <text fg={t().fg}>{n().body.slice(0, 6000)}</text>
            </box>
          )}
        </Show>
      </Panel>
    </box>
  );
}
