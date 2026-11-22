// Screen 16 Knowledge graph (design §6.16). Four views: neighbours (layered around a focus node), path (between
// two nodes), hubs (most-connected symbols), communities. Find with /, enter re-centres on the selected neighbour.
import { useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, onMount, Show } from "solid-js";
import type { App } from "../app.ts";
import { type GNeighbour, type GNode, GraphView, layered } from "../components/GraphView.tsx";
import { EmptyState, KeyHints, Panel } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";

type View = "neighbours" | "path" | "hubs" | "communities";
interface Summary {
  available: boolean;
  producer?: string;
  nodes?: number;
  edges?: number;
  files?: number;
  hubs?: Array<GNode & { degree: number }>;
  communities?: Array<{ id: string; size: number }>;
}

export function Graph(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const dims = useTerminalDimensions();
  const [view, setView] = createSignal<View>("hubs");
  const [summary, setSummary] = createSignal<Summary>({ available: false });
  const [focus, setFocus] = createSignal<GNode | null>(null);
  const [nbs, setNbs] = createSignal<GNeighbour[]>([]);
  const [depth, setDepth] = createSignal(1);
  const [sel, setSel] = createSignal(0);
  const [finding, setFinding] = createSignal<"find" | "path" | null>(null);
  const [pathFrom, setPathFrom] = createSignal<GNode | null>(null);
  const [path, setPath] = createSignal<Array<{ node: GNode; relation: string | null }> | null>(null);
  const base = () => `/projects/${app.projectId()}/graph`;

  onMount(() => {
    if (app.projectId())
      void app.api
        .get<Summary>(`${base()}/summary`)
        .then(setSummary)
        .catch(() => undefined);
  });

  const centre = (id: string) =>
    void app.api
      .get<{ node: GNode; neighbours: GNeighbour[] }>(
        `${base()}?id=${encodeURIComponent(id)}&depth=${depth()}&limit=60`,
      )
      .then((r) => {
        setFocus(r.node);
        setNbs(r.neighbours);
        setSel(0);
        setView("neighbours");
      })
      .catch((e) => app.notify(String(e), "warn"));

  const ordered = () => {
    const l = layered(nbs());
    return [...l.left, ...l.right];
  };
  const listLen = () =>
    view() === "neighbours"
      ? ordered().length
      : view() === "hubs"
        ? (summary().hubs?.length ?? 0)
        : view() === "communities"
          ? (summary().communities?.length ?? 0)
          : (path()?.length ?? 0);

  registerScreenKeys("graph", (k) => {
    if (finding()) {
      if (k === "escape") setFinding(null);
      return true;
    }
    if (k === "/") setFinding("find");
    else if (k === "n") setView("neighbours");
    else if (k === "h") setView("hubs");
    else if (k === "c") setView("communities");
    else if (k === "p") {
      if (!focus()) {
        app.notify("centre on a node first, then p picks the path target", "warn");
        return true;
      }
      setPathFrom(focus());
      setFinding("path");
    } else if (k === "+" || k === "=") {
      setDepth((d) => Math.min(3, d + 1));
      if (focus()) centre(focus()!.id);
    } else if (k === "-") {
      setDepth((d) => Math.max(1, d - 1));
      if (focus()) centre(focus()!.id);
    } else if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(listLen() - 1, s + 1));
    else if (k === "return" || k === "enter") {
      const target =
        view() === "neighbours"
          ? ordered()[sel()]?.node
          : view() === "hubs"
            ? summary().hubs?.[sel()]
            : view() === "path"
              ? path()?.[sel()]?.node
              : undefined;
      if (target) centre(target.id);
    } else return false;
    return true;
  });

  const onFind = (q: string) => {
    const kind = finding();
    setFinding(null);
    if (!q.trim()) return;
    if (kind === "path" && pathFrom()) {
      void app.api
        .get<{ path: Array<{ node: GNode; relation: string | null }> | null }>(
          `${base()}?from=${encodeURIComponent(pathFrom()!.id)}&to=${encodeURIComponent(q)}`,
        )
        .then((r) => {
          setPath(r.path);
          setSel(0);
          setView("path");
          if (!r.path) app.notify(`no path from ${pathFrom()!.label} to ${q}`, "warn");
        });
      return;
    }
    void app.api.get<{ nodes: GNode[] }>(`${base()}?q=${encodeURIComponent(q)}`).then((r) => {
      if (r.nodes[0]) centre(r.nodes[0].id);
      else app.notify(`no node matches ${q}`, "warn");
    });
  };

  return (
    <Panel
      theme={t()}
      title={`Knowledge graph · ${view()}${summary().producer ? ` · ${summary().producer}` : ""}`}
      flexGrow={1}
    >
      <Show
        when={summary().available}
        fallback={<EmptyState theme={t()} message="The code graph is built during ingestion." hint="i Ingestion" />}
      >
        <text
          fg={t().muted}
        >{`${summary().files} files · ${summary().nodes} nodes · ${summary().edges} edges · depth ${depth()}`}</text>
        <Show when={finding()}>
          <input
            focused
            placeholder={finding() === "path" ? `path from ${pathFrom()?.label} to…` : "find symbol or file…"}
            backgroundColor={t().panel}
            textColor={t().fg}
            onSubmit={onFind}
          />
        </Show>
        <Show when={view() === "neighbours" && focus()}>
          <GraphView theme={t()} focus={focus()!} neighbours={nbs()} selected={sel()} width={dims().width - 8} />
        </Show>
        <Show when={view() === "hubs"}>
          <For each={summary().hubs ?? []}>
            {(h, i) => (
              <text
                bg={i() === sel() ? t().selection : undefined}
                fg={t().fg}
              >{`${String(h.degree).padStart(4)}  ${h.label}  (${h.kind} · ${h.file ?? ""})`}</text>
            )}
          </For>
        </Show>
        <Show when={view() === "communities"}>
          <For each={summary().communities ?? []}>
            {(c, i) => (
              <text
                bg={i() === sel() ? t().selection : undefined}
                fg={t().fg}
              >{`${String(c.size).padStart(5)}  ${c.id}`}</text>
            )}
          </For>
        </Show>
        <Show when={view() === "path"}>
          <Show
            when={path()}
            fallback={<text fg={t().muted}>No path yet: centre on a node, press p, type the target.</text>}
          >
            <For each={path()!}>
              {(s, i) => (
                <text
                  bg={i() === sel() ? t().selection : undefined}
                  fg={t().fg}
                >{`${i() ? `  └─${s.relation}→ ` : ""}${s.node.label} (${s.node.kind})`}</text>
              )}
            </For>
          </Show>
        </Show>
        <KeyHints
          theme={t()}
          hints={[
            ["/", "find"],
            ["n", "neighbours"],
            ["p", "path"],
            ["h", "hubs"],
            ["c", "communities"],
            ["+/-", "depth"],
            ["enter", "centre"],
          ]}
        />
      </Show>
    </Panel>
  );
}
