import { Show } from "solid-js";
import { KeyHints } from "../components/Panel.tsx";
import type { Theme } from "../theme/tokens.ts";

export type InputMode = "none" | "command" | "message";

export function CommandBar(props: {
  theme: Theme;
  mode: InputMode;
  toast?: { msg: string; level: "info" | "warn" | "error" } | null;
  hints: Array<[string, string]>;
  onSubmit: (line: string) => void;
  onCancel: () => void;
}) {
  const t = () => props.theme;
  return (
    <box flexDirection="row" height={1} flexShrink={0} backgroundColor={t().panel} paddingLeft={1}>
      <Show
        when={props.mode !== "none"}
        fallback={
          <Show
            when={props.toast}
            fallback={
              <box flexDirection="row" gap={2}>
                <text fg={t().muted}>› type / for commands, : to message an agent</text>
                <KeyHints theme={t()} hints={props.hints} />
              </box>
            }
          >
            {(toast: () => { msg: string; level: string }) => (
              <text fg={toast().level === "error" ? t().danger : toast().level === "warn" ? t().warn : t().ok}>
                {toast().msg}
              </text>
            )}
          </Show>
        }
      >
        <text fg={t().accent}>{props.mode === "command" ? "/" : ":"}</text>
        <input
          focused
          flexGrow={1}
          placeholder={
            props.mode === "command" ? "command…  (esc to cancel)" : "agent-id message…  (agent-id+ for follow-up)"
          }
          backgroundColor={t().panel}
          textColor={t().fg}
          onSubmit={(v) => props.onSubmit(v)}
        />
      </Show>
    </box>
  );
}
