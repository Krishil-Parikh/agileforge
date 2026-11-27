// Screen 21 Command palette (DESIGN §6.21; plan P12-04): Ctrl+P over any screen. Fuzzy search over commands,
// agents, tasks, checkpoints and docs; recent commands first; Tab completes arguments; Enter runs the typed line or
// the selected item (items that still need arguments pre-fill the input instead); Esc goes back.
import { createSignal, For } from "solid-js";
import type { App } from "../app.ts";
import { Badge, KeyHints, Panel } from "../components/Panel.tsx";
import { parseMessageLine, runCommandLine } from "../keys/commands.ts";
import {
  completeLine,
  loadRecents,
  type PaletteSources,
  paletteItems,
  pushRecent,
  searchPalette,
} from "../keys/palette.ts";
import { registerScreenKeys } from "../screen-keys.ts";

export function Palette(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const [query, setQuery] = createSignal("");
  const [sel, setSel] = createSignal(0);
  const [recents, setRecents] = createSignal(loadRecents());
  const sources = (): PaletteSources => {
    const s = app.state().snapshot;
    return {
      agents: (s?.agents ?? []).map((a) => ({ id: a.id, role: a.role, status: a.status })),
      tasks: (s?.tasks ?? []).map((x) => ({ id: x.id, title: x.title, stage: x.stage })),
      checkpoints: (s?.checkpoints ?? []).map((c) => ({ id: c.id, label: c.label })),
      approvals: (s?.approvals ?? []).filter((a) => a.status === "pending").map((a) => ({ id: a.id, title: a.title })),
      projects: app.projects().map((p) => ({ id: p.id, name: p.name })),
    };
  };
  const results = () => searchPalette(paletteItems(sources(), recents()), query().replace(/^\//, ""));

  const run = (line: string) => {
    const l = line.trim();
    if (!l) return;
    setRecents(pushRecent(l));
    app.back();
    if (l.startsWith(":")) {
      const m = parseMessageLine(l);
      const id = app.projectId();
      if (!m || !id) return app.notify("usage: :<agent-id> <message>", "warn");
      void app.api
        .post(`/projects/${id}/agents/${m.agentId}/message`, { text: m.text, followUp: m.followUp })
        .then(() => app.notify(`sent to ${m.agentId}`))
        .catch((e) => app.notify(String(e), "error"));
    } else void runCommandLine(l, app.commandContext());
  };

  const submit = () => {
    const q = query();
    const typedArgs = /^[/:]\S+\s+\S/.test(q);
    if (typedArgs) return run(q);
    const it = results()[sel()];
    if (!it) return q.trim() ? run(q) : undefined;
    if (it.needsArgs) {
      setQuery(`${it.line.replace(/\s+$/, "")} `);
      setSel(0);
      return;
    }
    run(it.line);
  };

  registerScreenKeys("palette", (k) => {
    if (k === "up") setSel((s) => Math.max(0, s - 1));
    else if (k === "down") setSel((s) => Math.min(Math.max(0, results().length - 1), s + 1));
    else if (k === "tab") {
      const q = query().startsWith("/") ? query() : `/${query()}`;
      setQuery(completeLine(q, sources()));
    } else if (k === "escape") app.back();
    else if (k === "return" || k === "enter") submit();
    else return false;
    return true;
  });

  const tone = (k: string) =>
    k === "recent" ? "special" : k === "command" ? "accent" : k === "agent" ? "info" : k === "task" ? "ok" : "muted";
  return (
    <Panel theme={t()} title="Command palette" flexGrow={1}>
      <box flexDirection="row" gap={1}>
        <text fg={t().accent}>›</text>
        <input
          focused
          flexGrow={1}
          value={query()}
          placeholder="search commands, agents, tasks, checkpoints, docs…"
          backgroundColor={t().panel}
          textColor={t().fg}
          onInput={(v: string) => {
            setQuery(v);
            setSel(0);
          }}
        />
      </box>
      <For each={results()}>
        {(it, i) => (
          <box flexDirection="row" gap={1} backgroundColor={i() === sel() ? t().selection : undefined}>
            <Badge theme={t()} text={it.kind} tone={tone(it.kind)} />
            <text fg={t().fg}>{it.label}</text>
            <text fg={t().muted}>{it.detail}</text>
          </box>
        )}
      </For>
      <KeyHints
        theme={t()}
        hints={[
          ["↑↓", "select"],
          ["tab", "complete"],
          ["enter", "run"],
          ["esc", "close"],
        ]}
      />
    </Panel>
  );
}
