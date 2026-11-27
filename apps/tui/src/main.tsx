// TUI boot: discover the daemon, open the launcher, route keys (design §5, §9, §10).
import { render, useKeyboard, useRenderer } from "@opentui/solid";
import { createSignal, type JSX, Match, Switch } from "solid-js";
import { type App, createApp } from "./app.ts";
import { parseMessageLine, runCommandLine } from "./keys/commands.ts";
import { keyId, loadKeymap, resolveKey, type ScreenId } from "./keys/keymap.ts";
import { AppShell } from "./layout/AppShell.tsx";
import type { InputMode } from "./layout/CommandBar.tsx";
import { dispatchScreenKey } from "./screen-keys.ts";
import { SCREENS } from "./screens/index.tsx";
import { parseDisplayFlags, setDisplay } from "./theme/display.ts";
import type { TuiOptions } from "./types.ts";
import { copyToClipboard } from "./util/clipboard.ts";

function Root(props: { app: App }) {
  const app = props.app;
  const renderer = useRenderer();
  const keymap = loadKeymap(undefined, Object.keys(SCREENS), (w) => app.notify(w, "warn"));
  const [mode, setMode] = createSignal<InputMode>("none");
  const [inspectorOverlay, setInspectorOverlay] = createSignal(false);

  const submit = (line: string) => {
    const m = mode();
    setMode("none");
    if (!line.trim()) return;
    if (m === "command") void runCommandLine(line, app.commandContext());
    else if (m === "message") {
      const msg = parseMessageLine(line);
      const id = app.projectId();
      if (!msg || !id) return app.notify("usage: :<agent-id> <message>", "warn");
      void app.api
        .post(`/projects/${id}/agents/${msg.agentId}/message`, { text: msg.text, followUp: msg.followUp })
        .then(() => app.notify(`sent to ${msg.agentId}`))
        .catch((e) => app.notify(String(e), "error"));
    }
  };

  useKeyboard((k) => {
    const inputFocused = mode() !== "none";
    const id = keyId(k);
    if (inputFocused) {
      if (id === "escape") setMode("none");
      return;
    }
    // The palette owns the keyboard while open: typed letters go to its input, never to global shortcuts.
    if (app.screen() === "palette") {
      dispatchScreenKey("palette", id);
      return;
    }
    if (dispatchScreenKey(app.screen(), id)) return;
    const action = resolveKey(k, keymap, false);
    if (!action) return;
    switch (action.kind) {
      case "screen":
        if (app.projectId() || ["environment", "wizard"].includes(action.screen)) app.navigate(action.screen);
        break;
      case "palette":
        app.navigate("palette");
        break;
      case "command_mode":
        setMode("command");
        break;
      case "message_mode":
        if (app.projectId()) setMode("message");
        break;
      case "toggle_pause": {
        const s = app.state().snapshot;
        if (s) void runCommandLine(s.project.paused ? "/resume" : "/pause", app.commandContext());
        break;
      }
      case "focus_next":
      case "focus_prev":
        setInspectorOverlay((v) => !v);
        break;
      case "back":
        if (app.screen() === "mission" && app.projectId()) app.closeProject();
        else app.back();
        break;
      case "copy": {
        const text = app.copyTarget() ?? app.selectedAgent();
        if (!text) app.notify("nothing selected to copy", "warn");
        else {
          copyToClipboard(text);
          app.notify(`copied ${text.length > 40 ? `${text.slice(0, 40)}…` : text}`, "info");
        }
        break;
      }
      case "toggle_events":
        app.setEventsExpanded((v) => !v);
        break;
      case "quit":
        renderer.destroy();
        app.quit();
        break;
      default:
        break;
    }
  });

  const current = () => SCREENS[app.screen()] ?? SCREENS.launcher!;
  return (
    <Switch>
      <Match when={app.screen() === "launcher"}>{current().render(app) as JSX.Element}</Match>
      <Match when={true}>
        <AppShell
          app={app}
          screenTitle={current().title}
          main={current().render(app) as JSX.Element}
          {...(current().inspector ? { inspector: current().inspector!(app) as JSX.Element } : {})}
          inspectorOverlay={inspectorOverlay()}
          mode={mode()}
          hints={
            current().hints ?? [
              ["^P", "palette"],
              ["space", "pause"],
              ["?", "help"],
              ["q", "quit"],
            ]
          }
          onSubmit={submit}
          onCancel={() => setMode("none")}
        />
      </Match>
    </Switch>
  );
}

export async function startApp(opts: TuiOptions): Promise<void> {
  const disp = parseDisplayFlags(opts.argv ?? []);
  setDisplay(disp);
  const api = await opts.connect();
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((r) => {
    resolveDone = r;
  });
  const app = createApp(api, () => resolveDone());
  if (opts.projectId) await app.openProject(opts.projectId).catch(() => {});
  await render(() => <Root app={app} />, { exitOnCtrlC: true, targetFps: disp.fps });
  await done;
}
