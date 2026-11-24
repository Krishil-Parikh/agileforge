// Screen 07 Document studio (design §6.7): tabs for PRD / TA / DESIGN, markdown with REQ ids highlighted and
// inline comments under their section, mermaid ticks + preview (mmdc/Kitty/iTerm/Sixel when present, otherwise a
// clear "no renderer" note — fail soft), version compare (diffLines from the documents API), `c` comment,
// `r` request-changes, `a` approve, `E` edit-myself in $EDITOR (re-validated and re-checked on save via the
// documents API), and the read-only badge once approved.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AnyEvent } from "@agileforge/events";
import { useRenderer, useTerminalDimensions } from "@opentui/solid";
import { createEffect, createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { Badge, KeyHints, Panel, Table } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";

export const DOC_TABS = ["PRD", "TECHNICAL_APPROACH", "DESIGN"] as const;
export type DocTab = (typeof DOC_TABS)[number];

export interface DocComment {
  id: string;
  section: string;
  text: string;
  resolved: boolean;
}
export interface DocView {
  kind: DocTab;
  content: string;
  version: number;
  approved: boolean;
  sections: string[];
  comments: DocComment[];
  consistency: { detail: string }[];
  mermaid: { standard: string; problems: { i: number; error: string }[] };
}

export type RowKind = "h1" | "h2" | "text" | "code" | "comment" | "issue";
export interface Row {
  kind: RowKind;
  text: string;
  section?: string;
  req?: string;
}

/** Flatten a doc into render rows: REQ ids tagged, comments under their `##` section, findings at the end. */
export function renderRows(view: DocView): Row[] {
  const rows: Row[] = [];
  let inFence = false;
  let section = "";
  for (const line of view.content.split("\n")) {
    if (line.trimStart().startsWith("```")) inFence = !inFence;
    if (!inFence && line.startsWith("## ")) {
      section = line.slice(3).trim();
      rows.push({ kind: "h2", text: section, section });
      for (const c of view.comments.filter((x) => !x.resolved && x.section.toLowerCase() === section.toLowerCase()))
        rows.push({ kind: "comment", text: `💬 ${c.text}`, section });
    } else if (!inFence && line.startsWith("# ")) rows.push({ kind: "h1", text: line.slice(2) });
    else if (inFence) rows.push({ kind: "code", text: line });
    else {
      const req = /\bREQ-\d+\b/.exec(line)?.[0];
      rows.push({ kind: "text", text: line, ...(section ? { section } : {}), ...(req ? { req } : {}) });
    }
  }
  for (const f of view.consistency) rows.push({ kind: "issue", text: `⚠ ${f.detail}` });
  for (const p of view.mermaid.problems) rows.push({ kind: "issue", text: `⚠ diagram ${p.i + 1}: ${p.error}` });
  return rows;
}

/** Section of the row under the cursor (comment target). */
export function sectionAt(rows: Row[], cursor: number): string {
  for (let i = cursor; i >= 0; i--) {
    const s = rows[i]?.section;
    if (s) return s;
  }
  return rows[cursor]?.kind === "h2" ? rows[cursor]!.text : "";
}

export function mermaidTicks(view: DocView): string {
  const total = (view.content.match(/```mermaid/g) ?? []).length;
  const bad = view.mermaid.problems.length;
  return `${total - bad}/${total} ✓`;
}

export const EMPTY_VIEW: DocView = {
  kind: "PRD",
  content: "",
  version: 0,
  approved: false,
  sections: [],
  comments: [],
  consistency: [],
  mermaid: { standard: "structural", problems: [] },
};

export function DocumentStudio(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const renderer = useRenderer();
  const dims = useTerminalDimensions();
  const [tab, setTab] = createSignal(0);
  const [view, setView] = createSignal<DocView | null>(null);
  const [cursor, setCursor] = createSignal(0);
  const [capture, setCapture] = createSignal<null | "comment" | "changes">(null);
  const [draft, setDraft] = createSignal("");
  const [diffMode, setDiffMode] = createSignal(false);
  const [diffRows, setDiffRows] = createSignal<string[]>([]);

  const file = () => `${DOC_TABS[tab()]}${DOC_TABS[tab()] === "PRD" ? "" : ".md"}`;
  const kind = () => (["PRD", "TA", "DESIGN"] as const)[tab()];
  const load = () => {
    const id = app.projectId();
    if (!id) return;
    void app.api
      .get<DocView>(`/projects/${id}/documents/${kind()}`)
      .then((v) => {
        setView({ ...v, kind: DOC_TABS[tab()]! });
        setCursor((c) => Math.min(c, 10_000));
      })
      .catch(() => setView(null));
  };
  load();
  createEffect(() => {
    if (app.state().events.some((e: AnyEvent) => e.type === "checkpoint.created")) load();
  });

  const post = (body: Record<string, unknown>, done?: () => void) => {
    const id = app.projectId();
    if (!id) return;
    void app.api
      .post(`/projects/${id}/documents/${kind()}/review`, body)
      .then(done ?? load)
      .catch((e) => app.notify(String(e), "warn"));
  };

  const submitCapture = () => {
    const text = draft().trim();
    const mode = capture();
    setDraft("");
    setCapture(null);
    if (!text || !mode) return;
    if (mode === "comment") post({ action: "comment", section: sectionAt(renderRows(view()!), cursor()), text });
    else post({ action: "request-changes", text });
  };

  const comparePrev = () => {
    const v = view();
    const id = app.projectId();
    if (!v || v.version < 2 || !id) {
      app.notify("No previous version to compare", "warn");
      return;
    }
    void app.api
      .get<{ diff: string[] }>(`/projects/${id}/documents/${kind()}?diffA=${v.version - 1}&diffB=${v.version}`)
      .then((d) => setDiffRows(d.diff))
      .catch(() => app.notify("diff failed", "warn"));
  };

  /** `E` edit-myself: $EDITOR on the current content; on save the doc is re-ingested, re-validated and re-checked. */
  const editSelf = async () => {
    const doc = view();
    const id = app.projectId();
    if (!doc || !id) return;
    if (doc.approved) {
      app.notify("Approved docs are read-only — request changes first", "warn");
      return;
    }
    const f = join(mkdtempSync(join(tmpdir(), "af-edit-")), `${DOC_TABS[tab()]}.md`);
    writeFileSync(f, doc.content, "utf8");
    const editor = process.env.VISUAL || process.env.EDITOR || (process.platform === "win32" ? "notepad" : "vi");
    await renderer.suspend();
    try {
      Bun.spawnSync([...editor.split(" "), f], { stdio: ["inherit", "inherit", "inherit"] });
    } finally {
      await renderer.resume();
    }
    const content = readFileSync(f, "utf8");
    void app.api
      .post<{ sections: string[]; mermaid: unknown[]; consistency: unknown[] }>(
        `/projects/${id}/documents/${kind()}/review`,
        {
          action: "edit",
          content,
        },
      )
      .then((r) => {
        const issues = r.sections.length + r.mermaid.length + r.consistency.length;
        app.notify(
          issues
            ? `re-check: ${r.sections.length} section, ${r.mermaid.length} diagram, ${r.consistency.length} consistency issues`
            : "edit saved, re-checks clean",
          issues ? "warn" : "info",
        );
        load();
      })
      .catch((e) => app.notify(String(e), "warn"));
  };

  registerScreenKeys("documents", (k) => {
    if (capture()) {
      if (k === "escape") setCapture(null);
      else if (k === "return" || k === "enter") submitCapture();
      else if (k === "backspace") setDraft((d) => d.slice(0, -1));
      else if (k.length === 1) setDraft((d) => d + k);
      return true;
    }
    const rows = renderRows(view() ?? EMPTY_VIEW);
    if (k === "tab") setTab((x) => (x + 1) % 3);
    else if (k === "up" || k === "k") setCursor((c) => Math.max(0, c - 1));
    else if (k === "down" || k === "j") setCursor((c) => Math.min(Math.max(0, rows.length - 1), c + 1));
    else if (k === "c") setCapture("comment");
    else if (k === "r") setCapture("changes");
    else if (k === "a") post({ action: "approve" });
    else if (k === "v") {
      setDiffMode((d) => !d);
      if (!diffMode()) comparePrev();
    } else if (k === "p") {
      const mmdc = Bun.which("mmdc");
      app.notify(
        mmdc
          ? "preview: render pipeline lands with the Kitty/Sixel adapter (P12)"
          : "no mermaid renderer installed — ticks show validity instead",
        "info",
      );
    } else if (k === "E") void editSelf();
    else return false;
    return true;
  });

  const v = () => view();
  const rows = () => renderRows(v() ?? EMPTY_VIEW);
  const shown = () => (diffMode() ? diffRows().map((d) => ({ kind: "code" as RowKind, text: d })) : rows());
  const h = () => Math.max(8, dims().height - 14);

  return (
    <box flexDirection="column" flexGrow={1} gap={1}>
      <box flexDirection="row" gap={1}>
        <For each={DOC_TABS}>
          {(name, i) => (
            <Badge theme={t()} text={name} tone={i() === tab() ? (v()?.approved ? "ok" : "accent") : "muted"} />
          )}
        </For>
        <Show when={v()}>
          {(doc: () => DocView) => (
            <>
              <Badge theme={t()} text={`v${doc().version}`} tone="info" />
              <Badge
                theme={t()}
                text={doc().approved ? "APPROVED (read-only)" : "DRAFT"}
                tone={doc().approved ? "ok" : "warn"}
              />
              <Badge
                theme={t()}
                text={`mermaid ${mermaidTicks(doc())} (${doc().mermaid.standard})`}
                tone={doc().mermaid.problems.length ? "danger" : "ok"}
              />
              <text
                fg={t().muted}
              >{`sections ${doc().sections.length} · open comments ${doc().comments.filter((c) => !c.resolved).length}`}</text>
            </>
          )}
        </Show>
      </box>
      <Panel
        theme={t()}
        title={diffMode() ? `diff v${(v()?.version ?? 1) - 1} → v${v()?.version ?? 1}` : file()}
        flexGrow={1}
      >
        <Show
          when={v() || diffMode()}
          fallback={<text fg={t().muted}>No document yet — drafts appear after the kickoff debate.</text>}
        >
          <Table<Row>
            theme={t()}
            selected={diffMode() ? 0 : cursor()}
            maxRows={h()}
            rows={shown()}
            columns={[
              {
                title: "",
                width: 200,
                get: (r) => (r.kind === "h2" ? `── ${r.text} ` : `   ${r.text}`.slice(0, 200)),
                color: (r) =>
                  r.req
                    ? t().accent
                    : r.kind === "h1" || r.kind === "h2"
                      ? t().fg
                      : r.kind === "comment"
                        ? t().special
                        : r.kind === "issue"
                          ? t().danger
                          : r.kind === "code"
                            ? t().muted
                            : t().fg,
              },
            ]}
          />
        </Show>
        <KeyHints
          theme={t()}
          hints={[
            ["tab", "doc"],
            ["j/k", "scroll"],
            ["c", capture() === "comment" ? `→ ${draft()}` : "comment"],
            ["r", capture() === "changes" ? `→ ${draft()}` : "request changes"],
            ["v", "diff"],
            ["p", "preview"],
            ["E", "$EDITOR"],
            ["a", "approve"],
          ]}
        />
      </Panel>
      <text fg={t().muted}>{`${rows().length} lines · E edits in $EDITOR, re-validated on save`}</text>
    </box>
  );
}
