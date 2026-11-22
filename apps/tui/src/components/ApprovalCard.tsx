// Approval card (design §6.18): who asks, why, the exact change (command or diff), evidence, impact, reversibility.
import type { ApprovalView } from "@agileforge/events";
import { TextAttributes } from "@opentui/core";
import { For, Show } from "solid-js";
import type { Theme } from "../theme/tokens.ts";
import { ago } from "../util/format.ts";
import { DiffView } from "./DiffView.tsx";

export function ApprovalCard(props: { theme: Theme; a: ApprovalView; width: number; selectedOption?: number }) {
  const t = () => props.theme;
  const p = () => props.a.payload as Record<string, unknown>;
  const options = () => (p().options as Array<{ id: string; label: string }> | undefined) ?? [];
  return (
    <box flexDirection="column" gap={1}>
      <text attributes={TextAttributes.BOLD} fg={props.a.status === "pending" ? t().danger : t().fg}>
        {`${props.a.status === "pending" ? "⚑ " : ""}${props.a.title}`}
      </text>
      <text
        fg={t().muted}
      >{`${props.a.kind} · from ${props.a.agentId ?? "daemon"} · ${ago(props.a.createdAt)}${props.a.blocking ? " · blocks the project" : ""}`}</text>
      <Show when={p().why}>
        <text fg={t().fg} wrapMode="word">{`Why: ${String(p().why)}`}</text>
      </Show>
      <Show when={p().command}>
        <box flexDirection="column">
          <text fg={t().muted}>Command</text>
          <text fg={t().info}>{`$ ${String(p().command)}`}</text>
        </box>
      </Show>
      <Show when={p().diff}>
        <DiffView theme={t()} diff={String(p().diff)} width={props.width} maxLines={14} />
      </Show>
      <Show when={p().impact}>
        <text fg={t().fg} wrapMode="word">{`Impact: ${String(p().impact)}`}</text>
      </Show>
      <Show when={p().reversible !== undefined}>
        <text fg={p().reversible ? t().ok : t().warn}>
          {p().reversible ? `Reversible${p().undo ? `: ${String(p().undo)}` : ""}` : "Not easily reversible"}
        </text>
      </Show>
      <Show when={p().skip}>
        <text fg={t().muted} wrapMode="word">
          {String(p().skip)}
        </text>
      </Show>
      <Show when={options().length && props.a.status === "pending"}>
        <box flexDirection="column">
          <For each={options()}>
            {(o, i) => (
              <text bg={i() === (props.selectedOption ?? 0) ? t().selection : undefined}>
                <span style={{ fg: t().accent }}>{`${i() + 1} `}</span>
                <span style={{ fg: t().fg }}>{o.label}</span>
              </text>
            )}
          </For>
        </box>
      </Show>
    </box>
  );
}
