// Sprint review ceremony (plan P9-11; TA §16.7): demo results per task, REQ coverage against the PRD, and a
// deferred list built from unfinished tasks + active degraded modes. Each seat gives a structured
// accept/extend verdict; the chair writes review.md + a demo script. The sprint_review checkpoint belongs to
// the SprintReview runner (P9-12). Pure structures + injected render/write, like every agile ceremony.
import { z } from "zod";
import type { Meeting } from "../meeting.ts";

export const ReviewOpinion = z.object({
  verdict: z.enum(["accept", "extend"]),
  notes: z.array(z.string()).default([]),
});

export interface ReviewTask {
  id: string;
  title: string;
  reqIds: string[];
  status: "done" | "unfinished";
  demo?: string;
  result?: "passed" | "failed";
}

export const reqCoverage = (prdReqIds: string[], tasks: ReviewTask[]): { covered: string[]; missing: string[] } => {
  const done = new Set(tasks.filter((t) => t.status === "done").flatMap((t) => t.reqIds.map((r) => r.toUpperCase())));
  return {
    covered: prdReqIds.filter((r) => done.has(r.toUpperCase())),
    missing: prdReqIds.filter((r) => !done.has(r.toUpperCase())),
  };
};

export function renderReviewMd(o: {
  sprint: number;
  at: string;
  tasks: ReviewTask[];
  prdReqIds: string[];
  degraded: string[];
  opinions: Record<string, z.infer<typeof ReviewOpinion>>;
  names: Record<string, string>;
}): string {
  const cov = reqCoverage(o.prdReqIds, o.tasks);
  const deferred = [
    ...o.tasks.filter((t) => t.status !== "done").map((t) => `${t.id} ${t.title} (unfinished)`),
    ...o.degraded.map((d) => `degraded: ${d}`),
    ...cov.missing.map((r) => `${r} has no merged task`),
  ];
  const demos = o.tasks.filter((t) => t.demo).map((t) => `| ${t.id} | ${t.demo} | ${t.result ?? "-"} |`);
  return [
    `# Sprint review · sprint ${o.sprint}`,
    "",
    `_${o.at}_`,
    "",
    "## Demo script & results",
    demos.length ? `| task | demo | result |\n|---|---|---|\n${demos.join("\n")}` : "(no demos recorded)",
    "",
    "## REQ coverage",
    `- covered: ${cov.covered.join(", ") || "—"}`,
    `- missing: ${cov.missing.join(", ") || "—"}`,
    "",
    "## Team verdicts",
    ...Object.entries(o.opinions).map(
      ([id, x]) => `- ${o.names[id] ?? id}: **${x.verdict}**${x.notes.length ? ` — ${x.notes.join("; ")}` : ""}`,
    ),
    "",
    "## Deferred list",
    ...(deferred.length ? deferred.map((d) => `- ${d}`) : ["- (nothing deferred)"]),
    "",
  ].join("\n");
}

/** Run the review meeting: structured verdicts from each seat, then the summary + review.md write. */
export async function runReview(
  m: Meeting,
  o: {
    sprint: number;
    tasks: ReviewTask[];
    prdReqIds: string[];
    degraded: string[];
    render: (name: string, vars: Record<string, string>) => string;
    write: (path: string, content: string) => void;
    now?: string;
  },
): Promise<{ path: string; summary: string; opinions: Record<string, z.infer<typeof ReviewOpinion>> }> {
  m.start();
  const opinions: Record<string, z.infer<typeof ReviewOpinion>> = {};
  const names: Record<string, string> = {};
  for (const p of m.spec.participants) {
    names[p.id] = p.displayName;
    const prompt = o.render("review", {
      sprint: String(o.sprint),
      tasks: o.tasks.map((t) => `${t.id} ${t.title} [${t.status}]${t.result ? ` demo ${t.result}` : ""}`).join("\n"),
      coverage: reqCoverage(o.prdReqIds, o.tasks).missing.join(", ") || "complete",
    });
    opinions[p.id] = await m.host.structured(p, { prompt, purpose: "review" }, ReviewOpinion);
  }
  names[m.spec.chair.id] = m.spec.chair.displayName;
  const at = o.now ?? new Date().toISOString();
  const summary = renderReviewMd({
    sprint: o.sprint,
    at,
    tasks: o.tasks,
    prdReqIds: o.prdReqIds,
    degraded: o.degraded,
    opinions,
    names,
  });
  const path = `.team-memory/sprints/sprint-${String(o.sprint).padStart(2, "0")}/review.md`;
  o.write(path, summary);
  m.add({
    key: `1/review/${m.spec.chair.id}`,
    round: 1,
    speaker: m.spec.chair.id,
    text: summary,
    evidence: ["doc:review"],
    ts: Date.now(),
  });
  m.end(path);
  return { path, summary, opinions };
}
