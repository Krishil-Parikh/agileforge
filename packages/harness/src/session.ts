// Tree-structured JSONL session with branching (TA §8.2): every entry has id + parentId; the "leaf" pointer
// selects the active path. Restoring a checkpoint moves the leaf back; later entries stay in the file as a dead
// branch, so nothing is ever destroyed (TA §24.3).
// Adapted from earendil-works/pi@780bf31fca:packages/coding-agent/src/core/session-manager.ts — entry shapes
// (session header, message, compaction, model change), path building from leaf to root; pi's extension entries,
// migrations and HTML export removed; added mode-change and marker entries and fsync'd appends.
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";
import type { Message } from "@agileforge/llm";
import { newId } from "@agileforge/shared";

export interface EntryBase {
  type: string;
  id: string;
  parentId: string | null;
  ts: number;
}
export interface HeaderEntry {
  type: "session";
  id: string;
  version: 1;
  agentId: string;
  ts: number;
}
export interface MessageEntry extends EntryBase {
  type: "message";
  message: Message;
}
export interface CompactionEntry extends EntryBase {
  type: "compaction";
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
}
export interface ModeEntry extends EntryBase {
  type: "mode";
  mode: string;
  from: string;
}
export interface MarkerEntry extends EntryBase {
  type: "marker";
  label: string;
  data?: Record<string, unknown>;
}
export type SessionEntry = MessageEntry | CompactionEntry | ModeEntry | MarkerEntry;
type FileEntry = HeaderEntry | SessionEntry | { type: "leaf"; leafId: string | null; ts: number };

export class Session {
  private entries: SessionEntry[] = [];
  private byId = new Map<string, SessionEntry>();
  private leafId: string | null = null;
  readonly id: string;

  private constructor(
    readonly file: string,
    readonly agentId: string,
    id: string,
  ) {
    this.id = id;
  }

  /** Opens (or creates) the session file and replays it. */
  static open(file: string, agentId: string): Session {
    if (!existsSync(file)) {
      mkdirSync(dirname(file), { recursive: true });
      const s = new Session(file, agentId, newId("ses"));
      s.write({ type: "session", id: s.id, version: 1, agentId, ts: Date.now() });
      return s;
    }
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    let header: HeaderEntry | undefined;
    const parsed: FileEntry[] = [];
    for (const l of lines) {
      try {
        parsed.push(JSON.parse(l) as FileEntry);
      } catch {
        // A torn final line after a crash is ignored; everything before it was fsync'd.
      }
    }
    header = parsed.find((e): e is HeaderEntry => e.type === "session");
    const s = new Session(file, agentId, header?.id ?? newId("ses"));
    for (const e of parsed) {
      if (e.type === "session") continue;
      if (e.type === "leaf") {
        s.leafId = e.leafId;
        continue;
      }
      s.entries.push(e);
      s.byId.set(e.id, e);
      s.leafId = e.id;
    }
    return s;
  }

  private write(e: FileEntry): void {
    const fd = openSync(this.file, "a");
    try {
      writeSync(fd, `${JSON.stringify(e)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  get leaf(): string | null {
    return this.leafId;
  }

  private append<E extends SessionEntry>(e: Omit<E, "id" | "parentId" | "ts">): E {
    const entry = { ...e, id: newId("ent"), parentId: this.leafId, ts: Date.now() } as unknown as E;
    this.write(entry);
    this.entries.push(entry);
    this.byId.set(entry.id, entry);
    this.leafId = entry.id;
    return entry;
  }

  addMessage(message: Message): MessageEntry {
    return this.append<MessageEntry>({ type: "message", message });
  }
  addCompaction(summary: string, firstKeptEntryId: string, tokensBefore: number): CompactionEntry {
    return this.append<CompactionEntry>({ type: "compaction", summary, firstKeptEntryId, tokensBefore });
  }
  addMode(mode: string, from: string): ModeEntry {
    return this.append<ModeEntry>({ type: "mode", mode, from });
  }
  addMarker(label: string, data?: Record<string, unknown>): MarkerEntry {
    return this.append<MarkerEntry>({ type: "marker", label, ...(data ? { data } : {}) });
  }

  /** Moves the active leaf (checkpoint restore / fork). Later entries remain as a dead branch. */
  setLeaf(leafId: string | null): void {
    if (leafId !== null && !this.byId.has(leafId)) throw new Error(`unknown session entry ${leafId}`);
    this.leafId = leafId;
    this.write({ type: "leaf", leafId, ts: Date.now() });
  }

  /** Entries from root to the current leaf. */
  path(leafId: string | null = this.leafId): SessionEntry[] {
    const out: SessionEntry[] = [];
    let cur = leafId ? this.byId.get(leafId) : undefined;
    while (cur) {
      out.push(cur);
      cur = cur.parentId ? this.byId.get(cur.parentId) : undefined;
    }
    return out.reverse();
  }

  /** The transcript the model should see: latest compaction summary + messages kept after it. */
  messages(): Message[] {
    const path = this.path();
    let start = 0;
    let summary: string | undefined;
    for (let i = path.length - 1; i >= 0; i--) {
      const e = path[i]!;
      if (e.type === "compaction") {
        summary = e.summary;
        const kept = path.findIndex((x) => x.id === e.firstKeptEntryId);
        start = kept >= 0 ? kept : i + 1;
        break;
      }
    }
    const msgs = path.slice(start).flatMap((e) => (e.type === "message" ? [e.message] : []));
    return summary
      ? [
          { role: "user", content: [{ type: "text", text: `<summary of earlier work>\n${summary}\n</summary>` }] },
          ...msgs,
        ]
      : msgs;
  }

  messageEntries(): MessageEntry[] {
    return this.path().filter((e): e is MessageEntry => e.type === "message");
  }

  currentMode(fallback = "development"): string {
    const modes = this.path().filter((e): e is ModeEntry => e.type === "mode");
    return modes.at(-1)?.mode ?? fallback;
  }

  get size(): number {
    return this.entries.length;
  }
}

/** Appends a line and fsyncs before returning (append → fsync → acknowledge, TA §9.4). */
export function appendDurable(file: string, line: string): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, "");
  const fd = openSync(file, "a");
  try {
    writeSync(fd, line.endsWith("\n") ? line : `${line}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
