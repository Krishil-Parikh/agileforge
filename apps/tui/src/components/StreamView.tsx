// Assistant text + tool call rows (design §6.9): name, args summary, result glyph and timing.
import { For, Show } from "solid-js";
import { glyph } from "../theme/display.ts";
import type { Theme } from "../theme/tokens.ts";
import { formatDuration, trunc } from "../util/format.ts";

export interface StreamRow {
  kind: "text" | "tool" | "message";
  /** message rows (P12-06): who sent it ("you", "supervisor", another agent) and whether it was a follow-up. */
  from?: string;
  followUp?: boolean;
  text?: string;
  tool?: string;
  args?: string;
  ok?: boolean;
  running?: boolean;
  denied?: string;
  durationMs?: number;
  summary?: string;
}

export function StreamView(props: { theme: Theme; rows: StreamRow[]; width: number; maxRows: number }) {
  const t = () => props.theme;
  const shown = () => props.rows.slice(-props.maxRows);
  return (
    <box flexDirection="column">
      <For each={shown()}>
        {(r) => (
          <Show
            when={r.kind === "tool"}
            fallback={
              <text fg={r.kind === "message" ? t().accent : t().fg} wrapMode="word">
                {r.kind === "message"
                  ? `${glyph(r.followUp ? "follow" : "bullet")} ${r.from ?? "you"}: ${trunc(r.text ?? "", props.width * 2)}`
                  : trunc(r.text ?? "", props.width * 4)}
              </text>
            }
          >
            <text>
              <span style={{ fg: r.running ? t().warn : r.denied ? t().danger : r.ok ? t().ok : t().danger }}>
                {`${glyph(r.running ? "running" : r.denied ? "blocked" : r.ok ? "ok" : "fail")} `}
              </span>
              <span style={{ fg: t().info }}>{r.tool}</span>
              <span style={{ fg: t().fg }}>{` ${trunc(r.args ?? "", Math.max(10, props.width - 40))}`}</span>
              <span style={{ fg: t().muted }}>
                {r.running
                  ? "  running…"
                  : `  ${r.denied ? `denied: ${r.denied}` : (r.summary ?? "")} ${r.durationMs !== undefined ? formatDuration(r.durationMs) : ""}`}
              </span>
            </text>
          </Show>
        )}
      </For>
    </box>
  );
}
