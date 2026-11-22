// Screen 02 New project wizard (design §6.2): 6 steps — name, problem statement ($EDITOR or @file.md), source
// (empty = greenfield, URL = GitHub with a live reachability check, path = local folder with a detect preview),
// documents & datasets (file picker by path, existence checked), constraints, review & start.
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { useRenderer } from "@opentui/solid";
import { createSignal, For, Show } from "solid-js";
import type { App } from "../app.ts";
import { KeyHints, Panel } from "../components/Panel.tsx";
import { registerScreenKeys } from "../screen-keys.ts";

export const STEPS = [
  "Name",
  "Problem statement",
  "Source",
  "Documents & datasets",
  "Constraints",
  "Review & start",
] as const;

export type Source =
  | { type: "greenfield" }
  | { type: "github_url"; url: string }
  | { type: "local_dir"; path: string; mode: "isolated" | "in_place" };

export interface WizardDraft {
  name: string;
  problem: string;
  source: string;
  inPlace: boolean;
  files: string;
  constraints: string;
}

export const emptyDraft = (): WizardDraft => ({
  name: "",
  problem: "",
  source: "",
  inPlace: false,
  files: "",
  constraints: "",
});

export function parseSource(raw: string, inPlace = false): Source {
  const v = raw.trim();
  if (!v) return { type: "greenfield" };
  if (/^(https?:\/\/|git@)/.test(v)) return { type: "github_url", url: v };
  return {
    type: "local_dir",
    path: resolve(v.replace(/^~(?=\/|\\|$)/, process.env.HOME ?? process.env.USERPROFILE ?? "~")),
    mode: inPlace ? "in_place" : "isolated",
  };
}

const DATASET = new Set([".csv", ".tsv", ".parquet", ".jsonl", ".ndjson", ".xlsx", ".sqlite", ".db"]);

/** Comma/newline separated paths → documents vs datasets (by extension), with missing files reported. */
export function splitFiles(raw: string): { documents: string[]; datasets: string[]; missing: string[] } {
  const paths = raw
    .split(/[,\n]/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => resolve(p));
  const missing = paths.filter((p) => !existsSync(p));
  const ok = paths.filter((p) => existsSync(p));
  return {
    documents: ok.filter((p) => !DATASET.has(extname(p).toLowerCase())),
    datasets: ok.filter((p) => DATASET.has(extname(p).toLowerCase())),
    missing,
  };
}

/** Returns the reason a step can't be left yet, or null. */
export function stepError(step: number, d: WizardDraft): string | null {
  if (step === 0 && !d.name.trim()) return "a project name is required";
  if (step === 1 && d.problem.trim().length < 10) return "describe the problem in at least a sentence";
  if (step === 2) {
    const s = parseSource(d.source, d.inPlace);
    if (s.type === "local_dir" && (!existsSync(s.path) || !statSync(s.path).isDirectory()))
      return `${s.path} is not a folder`;
  }
  if (step === 3 && splitFiles(d.files).missing.length) return `not found: ${splitFiles(d.files).missing.join(", ")}`;
  return null;
}

/** Quick local detect preview for a folder (the real stack detection runs during ingestion). */
export function detectPreview(dir: string): string {
  try {
    const names = readdirSync(dir);
    const hints: string[] = [];
    if (names.includes(".git")) hints.push("git repo");
    if (names.includes("package.json")) hints.push("node");
    if (names.some((n) => /^(requirements.*\.txt|pyproject\.toml)$/.test(n))) hints.push("python");
    if (names.includes("go.mod")) hints.push("go");
    if (names.includes("Cargo.toml")) hints.push("rust");
    if (names.includes("Dockerfile")) hints.push("docker");
    return `${names.length} entries${hints.length ? ` · ${hints.join(", ")}` : ""}`;
  } catch {
    return "";
  }
}

const fieldOf = (step: number): keyof WizardDraft | null =>
  (["name", "problem", "source", "files", "constraints", null] as const)[step] ?? null;

export function Wizard(props: { app: App }) {
  const app = props.app;
  const t = () => app.theme();
  const renderer = useRenderer();
  const [step, setStep] = createSignal(0);
  const [draft, setDraft] = createSignal<WizardDraft>(emptyDraft());
  const [err, setErr] = createSignal<string | null>(null);
  const [urlStatus, setUrlStatus] = createSignal<string>("");
  const [busy, setBusy] = createSignal(false);
  const set = (k: keyof WizardDraft, v: string | boolean) => setDraft((d) => ({ ...d, [k]: v }));

  const checkUrl = (url: string) => {
    setUrlStatus("checking…");
    const https = url.startsWith("git@") ? url.replace(/^git@([^:]+):/, "https://$1/") : url;
    fetch(https.replace(/\.git$/, ""), { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(6000) })
      .then((r) =>
        setUrlStatus(
          r.ok
            ? "✓ reachable"
            : r.status === 404
              ? "✕ not found (private repos need a token in git)"
              : `⚠ HTTP ${r.status}`,
        ),
      )
      .catch(() => setUrlStatus("⚠ unreachable (offline?)"));
  };

  const next = () => {
    const e = stepError(step(), draft());
    setErr(e);
    if (e) return;
    if (step() === 2) {
      const s = parseSource(draft().source);
      if (s.type === "github_url") checkUrl(s.url);
    }
    if (step() < STEPS.length - 1) setStep(step() + 1);
    else void start();
  };

  /** Opens $EDITOR (or notepad / vi) on a temp file for the problem statement; the TUI is suspended meanwhile. */
  const editProblem = async () => {
    const f = join(mkdtempSync(join(tmpdir(), "af-ps-")), "problem.md");
    writeFileSync(f, draft().problem || "# Problem statement\n\n");
    const editor = process.env.VISUAL || process.env.EDITOR || (process.platform === "win32" ? "notepad" : "vi");
    await renderer.suspend();
    try {
      Bun.spawnSync([...editor.split(" "), f], { stdio: ["inherit", "inherit", "inherit"] });
    } finally {
      await renderer.resume();
    }
    set("problem", readFileSync(f, "utf8").trim());
  };

  const start = async () => {
    setBusy(true);
    const d = draft();
    const files = splitFiles(d.files);
    const src = parseSource(d.source, d.inPlace);
    try {
      const p = await app.api.post<{ id: string }>("/projects", {
        name: d.name.trim(),
        problemStatement: d.problem.trim(),
        source: src.type === "local_dir" ? { type: "local_dir", path: src.path } : src,
        workspaceMode: src.type === "local_dir" ? src.mode : "isolated",
        documents: files.documents,
        datasets: files.datasets,
        constraints: d.constraints,
      });
      await app.api.post(`/projects/${p.id}/start`, {});
      await app.refreshProjects();
      await app.openProject(p.id);
      app.navigate("ingestion");
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  };

  registerScreenKeys("wizard", (k) => {
    if (k === "escape") {
      if (step() === 0) app.back();
      else setStep(step() - 1);
      setErr(null);
      return true;
    }
    if (step() === 1 && k === "ctrl+e") {
      void editProblem();
      return true;
    }
    if (step() === 2 && k === "ctrl+t") {
      set("inPlace", !draft().inPlace);
      return true;
    }
    if (step() === STEPS.length - 1 && (k === "return" || k === "enter")) {
      next();
      return true;
    }
    return true; // the focused input owns every other key (so typing "q" never quits)
  });

  const field = () => fieldOf(step());
  const src = () => parseSource(draft().source, draft().inPlace);
  const files = () => splitFiles(draft().files);

  return (
    <box flexDirection="row" flexGrow={1} gap={1}>
      <Panel theme={t()} title="Steps" width={28}>
        <For each={[...STEPS]}>
          {(s, i) => (
            <text fg={i() === step() ? t().accent : i() < step() ? t().ok : t().muted}>
              {`${i() < step() ? "✓" : i() === step() ? "›" : " "} ${i() + 1}. ${s}`}
            </text>
          )}
        </For>
      </Panel>
      <Panel theme={t()} title={`${step() + 1}/6 · ${STEPS[step()]}`} flexGrow={1}>
        <box flexDirection="column" gap={1}>
          <Show when={step() === 0}>
            <text fg={t().muted}>A short name for the project.</text>
          </Show>
          <Show when={step() === 1}>
            <text fg={t().muted}>
              What should the team build? One line here, ctrl+e opens $EDITOR, or @path/to/brief.md loads a file.
            </text>
            <Show when={draft().problem.length > 80}>
              <text fg={t().fg}>{`${draft().problem.slice(0, 300)}${draft().problem.length > 300 ? "…" : ""}`}</text>
            </Show>
          </Show>
          <Show when={step() === 2}>
            <text fg={t().muted}>
              Empty = greenfield · a GitHub URL · or a local folder path. ctrl+t toggles in-place vs isolated copy.
            </text>
            <text fg={t().fg}>
              {src().type === "greenfield"
                ? "→ greenfield (empty repo)"
                : src().type === "github_url"
                  ? `→ clone ${(src() as { url: string }).url} ${urlStatus()}`
                  : `→ local folder (${draft().inPlace ? "in place: agents work on your repo via worktrees" : "isolated copy (safer)"}) ${detectPreview((src() as { path: string }).path)}`}
            </text>
          </Show>
          <Show when={step() === 3}>
            <text fg={t().muted}>
              Comma-separated paths. PDF/MD/DOCX/TXT/SQL/OpenAPI/images → documents; CSV/Parquet/JSONL/Excel/SQLite →
              datasets.
            </text>
            <text fg={t().fg}>{`${files().documents.length} documents · ${files().datasets.length} datasets`}</text>
          </Show>
          <Show when={step() === 4}>
            <text fg={t().muted}>
              Hard rules, one per line or separated by ";" (e.g. must not touch billing/, use Postgres).
            </text>
          </Show>
          <Show when={step() === 5}>
            <text fg={t().fg}>{`Name: ${draft().name}`}</text>
            <text fg={t().fg}>{`Problem: ${draft().problem.slice(0, 160)}`}</text>
            <text
              fg={t().fg}
            >{`Source: ${src().type}${src().type === "local_dir" ? ` (${(src() as { mode: string }).mode})` : ""}`}</text>
            <text
              fg={t().fg}
            >{`Inputs: ${files().documents.length} documents, ${files().datasets.length} datasets`}</text>
            <text fg={t().fg}>{`Constraints: ${draft().constraints || "none"}`}</text>
            <text fg={t().accent}>
              {busy() ? "creating…" : "enter to create the project and start preflight + ingestion"}
            </text>
          </Show>
          <Show when={field()}>
            {(f: () => keyof WizardDraft) => (
              <input
                focused
                value={String(draft()[f()])}
                placeholder="type, then enter"
                backgroundColor={t().panel}
                textColor={t().fg}
                onInput={(v) => set(f(), v)}
                onSubmit={(v) => {
                  if (f() === "problem" && v.trim().startsWith("@")) {
                    const p = resolve(v.trim().slice(1));
                    if (existsSync(p)) set("problem", readFileSync(p, "utf8").trim());
                    else return setErr(`${p} not found`);
                  } else if (f() === "constraints")
                    set(
                      "constraints",
                      v
                        .split(";")
                        .map((x) => x.trim())
                        .filter(Boolean)
                        .map((x) => `- ${x}`)
                        .join("\n"),
                    );
                  else set(f(), v);
                  next();
                }}
              />
            )}
          </Show>
          <Show when={err()}>
            <text fg={t().danger}>{err()!}</text>
          </Show>
        </box>
        <KeyHints
          theme={t()}
          hints={[
            ["enter", "next"],
            ["esc", "back"],
            ...(step() === 1 ? ([["^E", "$EDITOR"]] as Array<[string, string]>) : []),
            ...(step() === 2 ? ([["^T", "in-place"]] as Array<[string, string]>) : []),
          ]}
        />
      </Panel>
    </box>
  );
}
