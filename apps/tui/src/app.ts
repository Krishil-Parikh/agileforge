// App-level state: connection, project list, the open project's store, routing, toasts.
// Screens only read from here and call commands; they never call the API directly (design §10).
import type { AnyEvent, DaemonClient, EnvReport, ProjectState, ProjectSummary } from "@agileforge/events";
import { batch, createSignal } from "solid-js";
import type { CommandContext } from "./keys/commands.ts";
import type { ScreenId } from "./keys/keymap.ts";
import { type ClientState, emptyState, fromSnapshot, reduceAll } from "./store/project-store.ts";
import { display, frameBatcher, themeFor } from "./theme/display.ts";
import type { Theme } from "./theme/tokens.ts";

export interface Toast {
  msg: string;
  level: "info" | "warn" | "error";
}

/** Terminal bell for blocking approvals (design §7.1); disable with AGILEFORGE_BELL=0. */
const BELL = String.fromCharCode(7);

export function createApp(api: DaemonClient, quit: () => void) {
  const [theme, setTheme] = createSignal<Theme>(themeFor());
  const [online, setOnline] = createSignal(true);
  const [projects, setProjects] = createSignal<ProjectSummary[]>([]);
  const [projectId, setProjectId] = createSignal<string | null>(null);
  const [state, setState] = createSignal<ClientState>(emptyState());
  const [screen, setScreen] = createSignal<ScreenId>("launcher");
  const [history, setHistory] = createSignal<ScreenId[]>([]);
  const [toast, setToast] = createSignal<Toast | null>(null);
  const [env, setEnv] = createSignal<EnvReport | null>(null);
  const [eventsExpanded, setEventsExpanded] = createSignal(false);
  const [selectedAgent, setSelectedAgent] = createSignal<string | null>(null);
  /** What `y` copies (P12-11): screens set their selected item's id / path / SHA / message. */
  const [copyTarget, setCopyTarget] = createSignal<string | null>(null);
  let follow: AbortController | null = null;
  let refetchTimer: ReturnType<typeof setTimeout> | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  const notify = (msg: string, level: Toast["level"] = "info") => {
    setToast({ msg, level });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => setToast(null), 4000);
  };

  const navigate = (s: ScreenId) => {
    if (s === screen()) return;
    setHistory((h) => [...h.slice(-20), screen()]);
    setScreen(s);
  };

  const back = () => {
    const h = history();
    if (!h.length) return;
    setScreen(h[h.length - 1]!);
    setHistory(h.slice(0, -1));
  };

  async function refreshProjects(): Promise<void> {
    try {
      setProjects(await api.get<ProjectSummary[]>("/projects"));
      setOnline(true);
    } catch {
      setOnline(false);
    }
  }

  async function refreshEnv(fresh = false): Promise<void> {
    try {
      setEnv(await api.get<EnvReport>(`/env${fresh ? "?fresh=1" : ""}`));
    } catch (e) {
      notify(`env scan failed: ${String(e)}`, "error");
    }
  }

  async function refetchSnapshot(): Promise<void> {
    const id = projectId();
    if (!id) return;
    try {
      const snap = await api.get<ProjectState>(`/projects/${id}/state`);
      setState((s) => fromSnapshot(snap, s));
    } catch {}
  }

  /** Snapshot first, then SSE from lastSeq; reconnects resume from the last seen seq (TA §25.3). */
  async function openProject(id: string): Promise<void> {
    follow?.abort();
    const snap = await api.get<ProjectState>(`/projects/${id}/state`);
    batch(() => {
      setProjectId(id);
      setState(fromSnapshot(snap));
    });
    const ac = new AbortController();
    follow = ac;
    // P12-10: one state update per frame however fast events arrive.
    const evBatch = frameBatcher<AnyEvent>((evs) => setState((s) => reduceAll(s, evs)), display().fps);
    void api.follow(
      id,
      snap.lastSeq,
      (ev) => {
        evBatch.push(ev);
        // Quiet by default (design §7.1): only blocking approvals toast and ring the bell.
        if (ev.type === "approval.requested" && ev.payload.blocking) {
          notify(`⚑ ${ev.payload.title}`, "warn");
          if (process.env.AGILEFORGE_BELL !== "0") process.stdout.write(BELL);
        }
        if (state().stale && !refetchTimer) {
          refetchTimer = setTimeout(() => {
            refetchTimer = null;
            void refetchSnapshot();
          }, 250);
        }
      },
      { signal: ac.signal, onState: (st) => setOnline(st === "online") },
    );
    navigate("mission");
  }

  function closeProject(): void {
    follow?.abort();
    follow = null;
    batch(() => {
      setProjectId(null);
      setState(emptyState());
      setScreen("launcher");
    });
    void refreshProjects();
  }

  const commandContext = (): CommandContext => ({
    api,
    projectId: projectId(),
    navigate,
    notify,
    quit,
    // /open accepts an id or a project name.
    open: (q) => {
      const hit = projects().find((x) => x.id === q || x.name === q);
      if (!hit) return notify(`no project "${q}"`, "warn");
      void openProject(hit.id);
    },
  });

  return {
    api,
    theme,
    setTheme,
    online,
    projects,
    projectId,
    state,
    screen,
    navigate,
    back,
    toast,
    notify,
    env,
    refreshEnv,
    refreshProjects,
    openProject,
    closeProject,
    refetchSnapshot,
    eventsExpanded,
    setEventsExpanded,
    selectedAgent,
    setSelectedAgent,
    copyTarget,
    setCopyTarget,
    commandContext,
    quit,
  };
}

export type App = ReturnType<typeof createApp>;
