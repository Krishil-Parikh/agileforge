// The three project documents (with their version history) and the reports meetings leave behind, as web artifacts.
// Reads are cached: a document version never changes, so only a new version costs anything. Owner: apps/gateway.
import type { DaemonClient } from "@agileforge/events";
import type { ProjectFeed } from "./feed.ts";
import type { WireArtifact, WireArtifactVersion } from "./wire.ts";

const DOCS = [
  { kind: "prd", id: "art-prd", title: "Product requirements" },
  { kind: "ta", id: "art-tech", title: "Technical approach" },
  { kind: "design", id: "art-design", title: "Design" },
] as const;

interface DocResponse {
  kind: string;
  content: string;
  version: number;
  approved: boolean;
  openRequests: number;
}

export class ArtifactReader {
  private readonly versions = new Map<string, WireArtifactVersion>();
  private readonly notes = new Map<string, string>();

  constructor(
    private readonly client: DaemonClient,
    private readonly projectId: string,
  ) {}

  private path(rest: string): string {
    return `/projects/${encodeURIComponent(this.projectId)}/${rest}`;
  }

  async read(feed: ProjectFeed): Promise<WireArtifact[]> {
    const docs = await Promise.all(DOCS.map((d) => this.document(d)));
    return [...docs.filter((d) => d !== null), ...(await this.reports(feed))];
  }

  private async document(d: (typeof DOCS)[number]): Promise<WireArtifact | null> {
    const doc = await this.client.get<DocResponse>(this.path(`documents/${d.kind}?brief=1`)).catch(() => null);
    if (!doc) return null;
    const versions: WireArtifactVersion[] = [];
    for (let v = 1; v <= doc.version; v++) versions.push(await this.version(d.kind, v));
    const acceptedBy = doc.approved ? ["You"] : [];
    const last = versions.at(-1);
    if (last) versions[versions.length - 1] = { ...last, acceptedBy };
    return {
      id: d.id,
      title: d.title,
      filename: doc.kind,
      status: doc.approved ? "approved" : doc.openRequests ? "draft" : "in_review",
      currentVersion: `v${doc.version}`,
      acceptedCount: doc.approved ? 1 : 0,
      totalRequired: 1,
      versions,
      markdownContent: doc.content,
      acceptedBy,
    };
  }

  private async version(kind: string, v: number): Promise<WireArtifactVersion> {
    const key = `${kind}:${v}`;
    const hit = this.versions.get(key);
    if (hit) return hit;
    const diff =
      v > 1
        ? await this.client
            .get<{ diff: string[] }>(this.path(`documents/${kind}?diffA=${v - 1}&diffB=${v}`))
            .then((r) => r.diff)
            .catch(() => [])
        : [];
    const pick = (sign: string) => diff.filter((l) => l.startsWith(sign)).map((l) => l.slice(1).trimStart());
    const additions = pick("+");
    const deletions = pick("-");
    const made: WireArtifactVersion = {
      version: `v${v}`,
      timestamp: "",
      author: "The team",
      summary: v === 1 ? "First draft" : `Revision: ${additions.length} lines added, ${deletions.length} removed`,
      diffAdditions: additions,
      diffDeletions: deletions,
      acceptedBy: [],
    };
    this.versions.set(key, made);
    return made;
  }

  /** Meeting minutes, decision records and sprint reports: every file a meeting said it wrote. */
  private async reports(feed: ProjectFeed): Promise<WireArtifact[]> {
    const paths = new Set(
      feed
        .of("meeting.ended")
        .map((e) => e.payload.summaryPath)
        .filter((p): p is string => !!p),
    );
    const out: WireArtifact[] = [];
    for (const full of paths) {
      const path = full.replace(/^\.team-memory\//, "");
      let body = this.notes.get(path);
      if (body === undefined) {
        const note = await this.client
          .get<{ body: string }>(this.path(`memory/note?path=${encodeURIComponent(path)}`))
          .catch(() => null);
        if (!note) continue;
        body = note.body;
        this.notes.set(path, body);
      }
      out.push({
        id: `file-${path}`,
        title: /^#\s+(.+)$/m.exec(body)?.[1] ?? path.split("/").at(-1)!,
        filename: path,
        status: "approved",
        currentVersion: "v1",
        acceptedCount: 1,
        totalRequired: 1,
        markdownContent: body,
      });
    }
    return out;
  }
}
