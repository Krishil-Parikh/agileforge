// Shown for screens whose data source lands in a later build phase (empty-state pattern, design §7.5).
import type { App } from "../app.ts";
import { EmptyState, Panel } from "../components/Panel.tsx";

export function Placeholder(props: { app: App; title: string; why: string; hint?: string }) {
  return (
    <Panel theme={props.app.theme()} title={props.title} flexGrow={1}>
      <EmptyState theme={props.app.theme()} message={props.why} {...(props.hint ? { hint: props.hint } : {})} />
    </Panel>
  );
}
