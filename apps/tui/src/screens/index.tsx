// Screen registry (design §2 screen map). Screens whose data lands in later phases show an explanatory empty state.
import type { JSX } from "solid-js";
import type { App } from "../app.ts";
import { AgentDetail, AgentInspector, Agents } from "./Agents.tsx";
import { Approvals } from "./Approvals.tsx";
import { Board } from "./Board.tsx";
import { Costs } from "./Costs.tsx";
import { Diffs } from "./Diffs.tsx";
import { DocumentStudio } from "./DocumentStudio.tsx";
import { Environment } from "./Environment.tsx";
import { GitIntegration } from "./GitIntegration.tsx";
import { Graph } from "./Graph.tsx";
import { Ingestion } from "./Ingestion.tsx";
import { Launcher } from "./Launcher.tsx";
import { Logs } from "./Logs.tsx";
import { MeetingRoom } from "./MeetingRoom.tsx";
import { Meetings } from "./Meetings.tsx";
import { Memory } from "./Memory.tsx";
import { MissionControl } from "./MissionControl.tsx";
import { Oversight } from "./Oversight.tsx";
import { Palette } from "./Palette.tsx";
import { Placeholder } from "./Placeholder.tsx";
import { QAScreen } from "./QAScreen.tsx";
import { Roster } from "./Roster.tsx";
import { Timeline } from "./Timeline.tsx";
import { Wizard } from "./Wizard.tsx";

export interface ScreenDef {
  title: string;
  render: (app: App) => JSX.Element;
  inspector?: (app: App) => JSX.Element;
  hints?: Array<[string, string]>;
}

const later = (title: string, why: string, hint?: string): ScreenDef => ({
  title,
  render: (app) => <Placeholder app={app} title={title} why={why} {...(hint ? { hint } : {})} />,
});

export const SCREENS: Record<string, ScreenDef> = {
  launcher: { title: "Launcher", render: (app) => <Launcher app={app} /> },
  logs: {
    title: "Logs — every LLM, tool and memory call",
    render: (app) => <Logs app={app} />,
    hints: [
      ["f", "llm/tool/memory"],
      ["⏎", "full record"],
    ],
  },
  mission: {
    title: "Mission control",
    render: (app) => <MissionControl app={app} />,
    hints: [
      ["j/k", "task"],
      ["4", "board"],
    ],
  },
  agents: { title: "Agents", render: (app) => <Agents app={app} /> },
  agent_detail: {
    title: "Agent detail",
    render: (app) => <AgentDetail app={app} />,
    inspector: (app) => <AgentInspector app={app} />,
  },
  meetings: {
    title: "Standups & meetings",
    render: (app) => <Meetings app={app} />,
    hints: [
      ["⏎", "open room"],
      ["t", "restart from meeting"],
    ],
  },
  meeting_room: { title: "Meeting room", render: (app) => <MeetingRoom app={app} /> },
  roster: {
    title: "Team roster",
    render: (app) => <Roster app={app} />,
    hints: [
      ["+", "add dev"],
      ["-", "remove"],
      ["e", "lane"],
      ["m", "model"],
      ["↵", "approve"],
    ],
  },
  board: {
    title: "Sprint board",
    render: (app) => <Board app={app} />,
    hints: [
      ["v", "view"],
      ["r/x/R", "retry/cancel/reassign"],
    ],
  },
  documents: {
    title: "Document studio",
    render: (app) => <DocumentStudio app={app} />,
    hints: [
      ["tab", "doc"],
      ["c", "comment"],
      ["a", "approve"],
    ],
  },
  diffs: {
    title: "Diffs",
    render: (app) => <Diffs app={app} />,
    hints: [
      ["j/k", "file"],
      ["n/N", "hunk"],
      ["a", "by agent"],
    ],
  },
  git: {
    title: "Git & integration",
    render: (app) => <GitIntegration app={app} />,
    hints: [["r", "refresh"]],
  },
  qa: {
    title: "QA & verification",
    render: (app) => <QAScreen app={app} />,
    hints: [["j/k", "run"]],
  },
  memory: { title: "Memory", render: (app) => <Memory app={app} /> },
  graph: { title: "Knowledge graph", render: (app) => <Graph app={app} /> },
  ingestion: { title: "Ingestion", render: (app) => <Ingestion app={app} /> },
  timeline: {
    title: "Timeline",
    render: (app) => <Timeline app={app} />,
    hints: [
      ["R", "restart"],
      ["m", "manual"],
    ],
  },
  approvals: {
    title: "Approvals",
    render: (app) => <Approvals app={app} />,
    hints: [
      ["a", "approve"],
      ["r", "reject"],
      ["s", "skip"],
    ],
  },
  environment: { title: "Environment", render: (app) => <Environment app={app} /> },
  preflight: { title: "Environment preflight", render: (app) => <Environment app={app} /> },
  advisor: {
    title: "Advisor & supervisor",
    render: (app) => <Oversight app={app} />,
    hints: [
      ["c", "consult now"],
      ["r", "refresh"],
    ],
  },
  costs: {
    title: "Costs & telemetry",
    render: (app) => <Costs app={app} />,
    hints: [
      ["g", "group"],
      ["t", "trace"],
      ["x", "csv"],
    ],
  },
  wizard: { title: "New project", render: (app) => <Wizard app={app} /> },
  palette: {
    title: "Command palette",
    render: (app) => <Palette app={app} />,
    hints: [
      ["tab", "complete"],
      ["esc", "close"],
    ],
  },
};
