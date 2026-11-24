// Screen 05 Team roster (design §6.5): complexity score with each weighted signal as a bar, the coupling note,
// and the proposed roster. +/− add/remove a developer, e cycles the selected seat's lane, m cycles its model
// profile, Enter approves and starts the kickoff. Data comes from the team API (apps/daemon/src/team-api.ts);
// the TUI never touches packages directly (TA §6.3, apps/tui → events only).
import { useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { Badge, EmptyState, KeyHints, Panel, ProgressBar, Table } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";
import { agentColor } from "../theme/agent-colors.ts";
import { formatUsd } from "../util/format.ts";

interface Part {
  value: string;
  norm: number;
  weight: number;
  points: number;
}
interface Seat {
  id: string;
  role: string;
  displayName: string;
  lane: string | null;
  modelProfile: string;
  skills: string[];
}
interface Proposal {
  complexity: { score: number; parts: Record<string, Part> };
  roster: { developers: number; maxParallel: number; couplingNote: string | null; seats: Seat[] };
  approved: boolean;
}

const LANES = ["fullstack", "frontend", "backend", "data", "infra"];
const PROFILES = ["dev", "architect", "cheap", "utility", "advisor"];
const SIGNAL_ORDER = ["layers", "size", "coupling", "data", "integrations", "infra"];

export function nextIn(list: string[], cur: string | null): string {
  const i = cur ? list.indexOf(cur) : -1;
  return list[(i + 1) % list.length]!;
}

/** Weighted signals that actually carry information (points > 0), in display order (design §6.5 bars). */
export function signalRows(parts: Record<string, Part> | undefined): { name: string; part: Part }[] {
  if (!parts) return [];
  return SIGNAL_ORDER.map((name) => ({ name, part: parts[name] })).filter(
    (x): x is { name: string; part: Part } => !!x.part,
  );
}

export function Roster(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const dims = useTerminalDimensions();
  const [proposal, setProposal] = createSignal<Proposal | null>(null);
  const [sel, setSel] = createSignal(0);
  const [busy, setBusy] = createSignal(false);
  const seats = () => proposal()?.roster.seats ?? [];

  const load = () => {
    const id = app.projectId();
    if (!id) return;
    void app.api
      .get<Proposal>(`/projects/${id}/team`)
      .then((r) => setProposal(r))
      .catch((e) => app.notify(String(e), "error"));
  };
  load();

  const act = async (body: Record<string, unknown>) => {
    const id = app.projectId();
    if (!id || busy()) return;
    setBusy(true);
    try {
      await app.api.post(`/projects/${id}/team`, body);
      load();
    } catch (e) {
      app.notify(String(e), "warn");
    } finally {
      setBusy(false);
    }
  };

  const editSeat = (patch: { lane?: string; modelProfile?: string }) => {
    const seat = seats()[sel()];
    if (seat) act({ action: "set_seat", id: seat.id, ...patch });
  };

  registerScreenKeys("roster", (k) => {
    if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(seats().length - 1, s + 1));
    else if (k === "+") act({ action: "add_developer" });
    else if (k === "-") act({ action: "remove_developer" });
    else if (k === "e") {
      const seat = seats()[sel()];
      if (seat) editSeat({ lane: nextIn(LANES, seat.lane) });
    } else if (k === "m") {
      const seat = seats()[sel()];
      if (seat) editSeat({ modelProfile: nextIn(PROFILES, seat.modelProfile) });
    } else if (k === "r") load();
    else if (k === "return" || k === "enter") {
      void (async () => {
        const id = app.projectId();
        if (!id) return;
        await act({ action: "approve" });
        app.notify("Roster approved — kickoff debate starting", "info");
        app.navigate("meetings");
      })();
    } else return false;
    return true;
  });

  const score = () => proposal()?.complexity.score ?? 0;
  const parts = () => signalRows(proposal()?.complexity.parts);
  const spent = () => (app.state().snapshot?.agents ?? []).reduce((a, x) => a + (x.costUsd ?? 0), 0);
  const h = () => Math.max(10, dims().height - 18);
  const approved = () => proposal()?.approved ?? false;

  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title="Complexity" width={40}>
        <box flexDirection="row" gap={1}>
          <text fg={t().fg}>{`${score().toFixed(1)}/10`}</text>
          <Show when={proposal()}>
            {(pr: () => Proposal) => (
              <text
                fg={t().muted}
              >{`${pr().roster.developers} dev${pr().roster.developers === 1 ? "" : "s"} · max ${pr().roster.maxParallel} parallel`}</text>
            )}
          </Show>
        </box>
        <For each={parts()}>
          {({ name, part }) => (
            <box flexDirection="row" gap={1}>
              <text fg={t().muted}>{name.padEnd(12)}</text>
              <ProgressBar theme={t()} frac={part!.norm} width={12} tone={part!.points > 0 ? "info" : "muted"} />
              <text fg={t().muted}>{`${part!.value.slice(0, 12)}`}</text>
            </box>
          )}
        </For>
        <Show when={proposal()?.roster.couplingNote ?? ""} keyed>
          {(note: string) => <text fg={t().warn}>{note}</text>}
        </Show>
        <KeyHints
          theme={t()}
          hints={[
            ["+", "add dev"],
            ["-", "remove"],
            ["e", "lane"],
            ["m", "model"],
            ["↵", "approve"],
          ]}
        />
      </Panel>
      <Panel theme={t()} title={`Team (${seats().length})`} flexGrow={1}>
        <Show
          when={proposal()}
          fallback={
            <EmptyState
              theme={t()}
              message={busy() ? "Working…" : "Loading the proposed team…"}
              hint="forms after ingestion"
            />
          }
        >
          <Table<Seat>
            theme={t()}
            selected={sel()}
            maxRows={h()}
            rows={seats()}
            empty="No seats."
            columns={[
              { title: "agent", width: 16, get: (s) => s.id, color: (s) => agentColor(s.role, s.lane) },
              { title: "role", width: 13, get: (s) => s.role },
              { title: "lane", width: 11, get: (s) => s.lane ?? "—" },
              { title: "model", width: 10, get: (s) => s.modelProfile },
              { title: "skills", width: 28, get: (s) => s.skills.join(", ") || "—" },
            ]}
          />
          <box flexDirection="row" gap={1}>
            <Badge theme={t()} text={approved() ? "APPROVED" : "PROPOSED"} tone={approved() ? "ok" : "warn"} />
            <text fg={t().muted}>{`team cost so far ${formatUsd(spent())}`}</text>
          </box>
        </Show>
      </Panel>
    </box>
  );
}
