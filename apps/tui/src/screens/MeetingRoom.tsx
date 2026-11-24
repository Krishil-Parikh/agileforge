// Screen 06 Meeting room (design §6.6): the kickoff debate (and any later meeting) live — transcript grouped
// by round/question with stance tags and evidence refs, the agenda (open questions from the chair's cluster,
// ticks from decisions, ? for deadlock), participants with their last round, and round/cost counters. `i`
// interjects as the SME, `d` opens Approvals to decide a deadlock, `j` explains the judge step. Turns come from
// the meetings API and stay live through meeting.* events in the store.
import type { AnyEvent } from "@agileforge/events";
import { useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { Badge, EmptyState, KeyHints, Panel, Table } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";
import { agentColor } from "../theme/agent-colors.ts";
import { formatUsd } from "../util/format.ts";

export interface MeetingTurn {
  key: string;
  round: number;
  speaker: string;
  question?: string;
  stance?: string;
  text: string;
  evidence: string[];
  ts: number;
}

export interface AgendaItem {
  id: string;
  question: string;
  options: string[];
  mark: "✓" | "?" | "…";
}

/** Parse the chair's cluster turn (the raw ruling JSON the debate engine records). */
export function agendaFrom(turns: MeetingTurn[], decisions: Map<string, number>, deadlocks: Set<string>): AgendaItem[] {
  const cluster = turns.find((t) => t.question === undefined && t.key.startsWith("2/cluster/"));
  if (!cluster) return [];
  try {
    const raw = JSON.parse(cluster.text) as { questions: { id: string; question: string; options: string[] }[] };
    return raw.questions.map((q) => ({
      ...q,
      mark: deadlocks.has(q.id) ? "?" : decisions.has(q.id) ? "✓" : "…",
    }));
  } catch {
    return [];
  }
}

/** Fold meeting.* events (from the live stream) into decision confidences and deadlock ids per question. */
export function meetingState(events: AnyEvent[]): {
  decisions: Map<string, number>;
  deadlocked: Set<string>;
  ended: boolean;
} {
  const decisions = new Map<string, number>();
  const deadlocked = new Set<string>();
  let ended = false;
  for (const e of events) {
    if (e.type === "meeting.decision") {
      decisions.set(e.payload.question, e.payload.confidence);
      deadlocked.delete(e.payload.question);
    } else if (e.type === "meeting.deadlock") deadlocked.add(e.payload.question);
    else if (e.type === "meeting.ended") ended = true;
  }
  return { decisions, deadlocked, ended };
}

/** One line block per turn, grouped by round for the transcript panel. */
export function transcriptLines(turns: MeetingTurn[]): string[] {
  return turns.map(
    (t) => `${t.speaker}${t.stance ? ` [${t.stance}]` : ""}${t.evidence.length ? ` (${t.evidence.join(", ")})` : ""}`,
  );
}

export function MeetingRoom(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const dims = useTerminalDimensions();
  const [turns, setTurns] = createSignal<MeetingTurn[]>([]);
  const [sel, setSel] = createSignal(0);
  const [capturing, setCapturing] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const mid = "kickoff";

  const load = () =>
    void app.api
      .get<{ turns: MeetingTurn[] }>(`/projects/${app.projectId()}/meetings/${mid}`)
      .then((m) => {
        setTurns(m.turns);
        setSel((s) => Math.min(s, Math.max(0, m.turns.length - 1)));
      })
      .catch(() => undefined);
  load();

  const liveTurns = (): MeetingTurn[] => {
    const ev = app.state().events.filter((e) => e.type === "meeting.turn") as Extract<
      AnyEvent,
      { type: "meeting.turn" }
    >[];
    const seen = new Set(turns().map((x) => x.key));
    const out = [...turns()];
    for (const e of ev) {
      if (e.payload.meetingId !== mid) continue;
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
    return out.sort((a, b) => a.ts - b.ts || a.round - b.round);
  };

  const st = () => meetingState(app.state().events);
  const agenda = () => agendaFrom(liveTurns(), st().decisions, st().deadlocked);
  const participants = () => {
    const last = new Map<string, number>();
    for (const x of liveTurns()) last.set(x.speaker, Math.max(last.get(x.speaker) ?? 0, x.round));
    return [...last.entries()];
  };
  const round = () => liveTurns().reduce((a, x) => Math.max(a, x.round), 0);
  const cost = () => (app.state().snapshot?.agents ?? []).reduce((a, x) => a + (x.costUsd ?? 0), 0);

  const sendInterjection = () => {
    const text = draft().trim();
    setDraft("");
    setCapturing(false);
    if (!text) return;
    void app.api
      .post(`/projects/${app.projectId()}/meetings/${mid}/interject`, { text })
      .then(() => app.notify("Interjection queued — it lands as an SME turn next round", "info"))
      .catch((e) => app.notify(String(e), "warn"));
  };

  registerScreenKeys("meeting_room", (k) => {
    if (capturing()) {
      if (k === "escape") setCapturing(false);
      else if (k === "return" || k === "enter") sendInterjection();
      else if (k === "backspace") setDraft((d) => d.slice(0, -1));
      else if (k.length === 1) setDraft((d) => d + k);
      return true;
    }
    if (k === "up" || k === "k") setSel((s) => Math.max(0, s - 1));
    else if (k === "down" || k === "j") setSel((s) => Math.min(liveTurns().length - 1, s + 1));
    else if (k === "i") setCapturing(true);
    else if (k === "d") app.navigate("approvals");
    else if (k === "r") load();
    else return false;
    return true;
  });
  const h = () => Math.max(6, dims().height - 16);

  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title={`Transcript — ${mid} (round ${round()})`} flexGrow={1}>
        <Show
          when={liveTurns().length}
          fallback={
            <EmptyState
              theme={t()}
              message="No meeting turns yet — the kickoff debate starts once the roster is approved."
              hint="T Team roster"
            />
          }
        >
          <Table<{ line: string; turn: MeetingTurn }>
            theme={t()}
            selected={sel()}
            maxRows={h()}
            rows={liveTurns().map((x) => ({ line: transcriptLines([x])[0]!, turn: x }))}
            columns={[
              {
                title: "turn",
                width: 150,
                get: (r) => `R${r.turn.round} ${r.line}: ${r.turn.text.replace(/\s+/g, " ").slice(0, 90)}`,
                color: (r) => (r.turn.speaker === "sme" ? t().special : agentColor(r.turn.speaker, null)),
              },
            ]}
          />
        </Show>
        <KeyHints
          theme={t()}
          hints={[
            ["j/k", "scroll"],
            ["i", capturing() ? `say: ${draft() || "…"}` : "interject"],
            ["d", "deadlock"],
            ["r", "reload"],
          ]}
        />
      </Panel>
      <Panel theme={t()} title="Agenda" width={46}>
        <Show when={agenda().length} fallback={<text fg={t().muted}>No questions clustered yet.</text>}>
          <For each={agenda()}>
            {(q) => (
              <box flexDirection="column">
                <text>
                  <span style={{ fg: q.mark === "✓" ? t().ok : q.mark === "?" ? t().warn : t().muted }}>{q.mark} </span>
                  <span style={{ fg: t().fg }}>{q.question}</span>
                </text>
                <text fg={t().muted}>{`   ${q.options.join(" | ")}`}</text>
              </box>
            )}
          </For>
        </Show>
        <text fg={t().accent}>Participants</text>
        <For each={participants()}>
          {([id, r]) => (
            <text>
              <span style={{ fg: agentColor(id, null) }}>{id.padEnd(12)}</span>
              <span style={{ fg: t().muted }}>{`last round ${r}`}</span>
            </text>
          )}
        </For>
        <box flexDirection="row" gap={1}>
          <Badge theme={t()} text={st().ended ? "ENDED" : "LIVE"} tone={st().ended ? "info" : "ok"} />
          <text fg={t().muted}>{`${liveTurns().length} turns · ${formatUsd(cost())}`}</text>
        </box>
      </Panel>
    </box>
  );
}
