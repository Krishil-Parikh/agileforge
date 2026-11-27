// Screen 12 Standups & meetings (design §6.12, plan P9-16): every ceremony in one place — the kickoff
// meeting, each standup, review and retro — grouped by kind with their turn counts; the right pane renders
// the selected meeting's transcript and its ceremony summary (the chair's last turn). `t` restarts the
// project from the checkpoint taken at that meeting (fork, TA §11); `i` interjects on live meetings.
import type { AnyEvent } from "@agileforge/events";
import { useTerminalDimensions } from "@opentui/solid";
import { createEffect, createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { Badge, EmptyState, KeyHints, Panel, Table } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";
import { agentColor } from "../theme/agent-colors.ts";

export interface MeetingRow {
  id: string;
  kind: string;
  status: string;
  turns: number;
}
export interface MeetingTurnRow {
  key: string;
  round: number;
  speaker: string;
  question?: string;
  stance?: string;
  text: string;
  evidence: string[];
  ts: number;
}
export interface CheckpointRow {
  id: string;
  kind: string;
  label: string;
}

const KIND_ICON: Record<string, string> = { kickoff: "◆", standup: "◇", review: "▣", retro: "◎" };

/** Map a meeting id to the checkpoint kind that records its completion (for restart-from-meeting). */
export function checkpointKindFor(kind: string): string {
  if (kind === "kickoff") return "post_kickoff_debate";
  if (kind.startsWith("standup")) return "standup_complete";
  if (kind.startsWith("review")) return "sprint_review";
  if (kind.startsWith("retro")) return "sprint_retro_complete";
  return "manual";
}

/** Pick the newest matching checkpoint for a meeting; standups match by their summary path fragment. */
export function checkpointFor(meeting: MeetingRow, checkpoints: CheckpointRow[]): CheckpointRow | null {
  const kind = checkpointKindFor(meeting.kind);
  const matches = checkpoints.filter((c) => c.kind === kind);
  if (!matches.length) return null;
  const num = /-(\d+)(?:-(\d+))?$/.exec(meeting.id);
  if (meeting.kind.startsWith("standup") && num) {
    const byLabel = matches.filter((c) => c.label.includes(`standup-${num[2] ?? num[1]}.md`));
    if (byLabel.length) return byLabel[byLabel.length - 1]!;
  }
  return matches[matches.length - 1]!;
}

export function Meetings(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const dims = useTerminalDimensions();
  const [meetings, setMeetings] = createSignal<MeetingRow[]>([]);
  const [sel, setSel] = createSignal(0);
  const [turns, setTurns] = createSignal<MeetingTurnRow[]>([]);

  const load = () => {
    const id = app.projectId();
    if (!id) return;
    void app.api
      .get<MeetingRow[]>(`/projects/${id}/meetings`)
      .then(setMeetings)
      .catch(() => undefined);
  };
  load();

  const openTurns = () => {
    const m = meetings()[sel()];
    const id = app.projectId();
    if (!m || !id) return;
    void app.api
      .get<{ turns: MeetingTurnRow[] }>(`/projects/${id}/meetings/${m.id}`)
      .then((r) => setTurns(r.turns))
      .catch(() => setTurns([]));
  };
  createEffect(() => {
    if (meetings().length && meetings()[sel()]) openTurns();
  });

  // Live turns append from the stream while a meeting is running.
  const merged = (): MeetingTurnRow[] => {
    const seen = new Set(turns().map((x) => x.key));
    const out = [...turns()];
    for (const e of app.state().events as AnyEvent[]) {
      if (e.type !== "meeting.turn") continue;
      const m = meetings()[sel()];
      if (!m || e.payload.meetingId !== m.id) continue;
      const key = `${e.payload.round}/${e.payload.question ?? "-"}/${e.agentId ?? "?"}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        round: e.payload.round,
        speaker: e.agentId ?? "?",
        ...(e.payload.question ? { question: e.payload.question } : {}),
        ...(e.payload.stance ? { stance: e.payload.stance } : {}),
        text: e.payload.text,
        evidence: e.payload.evidence ?? [],
        ts: 0,
      });
    }
    return out.sort((a, b) => a.round - b.round || a.ts - b.ts);
  };

  const summary = (): string =>
    [...merged()]
      .reverse()
      .find((x) => x.key.includes("/summary/") || x.key.includes("/review/") || x.key.includes("/ruling/"))?.text ?? "";
  const checkpoints = (): CheckpointRow[] => (app.state().snapshot?.checkpoints ?? []) as unknown as CheckpointRow[];

  const restartFromMeeting = () => {
    const m = meetings()[sel()];
    if (!m) return;
    const ck = checkpointFor(m, checkpoints());
    if (!ck) {
      app.notify(`no checkpoint recorded for ${m.id}`, "warn");
      return;
    }
    const id = app.projectId();
    if (!id) return;
    void app.api
      .post(`/projects/${id}/restart`, { checkpointId: ck.id, confirm: ck.label.split(/\s+/)[0] })
      .then(() => app.notify(`forking from ${ck.label}`, "info"))
      .catch((e) => app.notify(String(e), "warn"));
  };

  registerScreenKeys("meetings", (k) => {
    if (k === "up" || k === "k") {
      setSel((s) => Math.max(0, s - 1));
      openTurns();
    } else if (k === "down" || k === "j") {
      setSel((s) => Math.min(Math.max(0, meetings().length - 1), s + 1));
      openTurns();
    } else if (k === "return" || k === "enter") app.navigate("meeting_room");
    else if (k === "t") restartFromMeeting();
    else if (k === "r") load();
    else return false;
    return true;
  });

  const h = () => Math.max(6, dims().height - 16);

  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title={`Ceremonies (${meetings().length})`} width={34}>
        <Table<MeetingRow>
          theme={t()}
          selected={sel()}
          maxRows={h()}
          rows={meetings()}
          empty="No meetings yet — kickoff starts after roster approval."
          columns={[
            {
              title: "meeting",
              width: 18,
              get: (m) => `${KIND_ICON[m.kind] ?? "◇"} ${m.id}`,
              color: (m) => agentColor(m.kind, null),
            },
            { title: "turns", width: 6, get: (m) => String(m.turns) },
            { title: "st", width: 6, get: (m) => m.status.slice(0, 6) },
          ]}
        />
        <KeyHints
          theme={t()}
          hints={[
            ["⏎", "room"],
            ["t", "restart here"],
            ["r", "reload"],
          ]}
        />
      </Panel>
      <Panel theme={t()} title={`Transcript — ${meetings()[sel()]?.id ?? "…"}`} flexGrow={1}>
        <Show
          when={merged().length}
          fallback={<EmptyState screen="meetings" theme={t()} message="No turns recorded for this meeting." />}
        >
          <For each={merged().slice(-Math.max(4, h()))}>
            {(x) => (
              <text>
                <span
                  style={{ fg: agentColor(x.speaker, null) }}
                >{`${x.speaker}${x.stance ? ` [${x.stance}]` : ""}`}</span>
                <span style={{ fg: t().fg }}>{`: ${x.text.replace(/\s+/g, " ").slice(0, 120)}`}</span>
              </text>
            )}
          </For>
          <Show when={summary() && summary().length < 400}>
            <text fg={t().muted}>── summary ──</text>
            <text fg={t().special}>{summary().slice(0, 380)}</text>
          </Show>
        </Show>
        <box flexDirection="row" gap={1}>
          <Badge theme={t()} text={meetings()[sel()]?.status ?? "none"} tone="info" />
          <text
            fg={t().muted}
          >{`checkpoint: ${checkpointFor(meetings()[sel()] ?? { id: "", kind: "", status: "", turns: 0 }, checkpoints())?.label ?? "—"}`}</text>
        </box>
      </Panel>
    </box>
  );
}
