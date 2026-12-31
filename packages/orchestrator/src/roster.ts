// Roster rules and skill assignment (TA §14.2, §14.3; plan P8-08).
//
// | Score   | Developers | Governance                          | Max parallel tasks                  |
// |---------|------------|-------------------------------------|-------------------------------------|
// | 0–3     | 1 full-stack | SM + QA + Verifier                | 1 (sequential)                      |
// | 3–6     | 2          | SM + Architect/Judge + QA + Verifier | 2                                   |
// | 6–8.5   | 3          | same                                | 3                                   |
// | 8.5–10  | 4          | same                                | 3 (4 only for fully separate roots) |
//
// High coupling lowers parallelism instead of adding developers. Skills: ingestion stack tags are split into
// lanes (frontend, backend, data, infra); each developer gets one primary lane plus at most two secondary skills.
// The judge and the advisor are not roster seats: the judge is a separate model call (different family from the
// debaters) and the advisor is consulted on demand.
import type { Complexity, Layer } from "./complexity.ts";

export const LANES = ["frontend", "backend", "data", "infra"] as const;
export type Lane = (typeof LANES)[number];

export interface SkillInfo {
  name: string;
  stackTags: string[];
}

export interface Seat {
  id: string;
  role: "scrum_master" | "architect" | "developer" | "qa" | "verifier";
  /** profiles/<profile>.md */
  profile: string;
  displayName: string;
  modelProfile: string;
  lane: string | null;
  skills: string[];
}

export interface Roster {
  score: number;
  developers: number;
  maxParallel: number;
  couplingNote: string | null;
  lanes: Record<string, string[]>;
  seats: Seat[];
}

export function developersFor(score: number): number {
  return score < 3 ? 1 : score < 6 ? 2 : score < 8.5 ? 3 : 4;
}

/**
 * Parallel task cap: the table above, then lowered by coupling (never below 1). `developers` is the team's actual
 * size when the SME fixed it (wizard maxDevelopers / roster edits); otherwise it follows the score.
 */
export function maxParallelFor(
  score: number,
  coupling: number | null,
  opts: { separateRoots?: boolean; developers?: number } = {},
): { max: number; note: string | null } {
  const devs = opts.developers ?? developersFor(score);
  let max = devs === 4 ? (opts.separateRoots ? 4 : 3) : devs;
  let note: string | null = null;
  if (coupling !== null && coupling >= 0.5 && max > 1) {
    note = `${Math.round(coupling * 100)}% of graph edges cross communities: tasks run sequentially (parallelism 1).`;
    max = 1;
  } else if (coupling !== null && coupling >= 0.3 && max > 1) {
    note = `${Math.round(coupling * 100)}% of graph edges cross communities: parallelism lowered to ${max - 1}.`;
    max -= 1;
  }
  return { max, note };
}

const LAYER_LANE: Record<Layer, Lane> = { ui: "frontend", api: "backend", db: "data", data_ml: "data", infra: "infra" };

/** Default skills per lane when the repo has no tags yet (greenfield), chosen by language hints. */
function defaultSkills(lane: Lane, python: boolean, ml: boolean): string[] {
  switch (lane) {
    case "frontend":
      return ["frontend-react"];
    case "backend":
      return [python ? "backend-fastapi" : "backend-node-hono"];
    case "data":
      return ml ? ["ml-pytorch-training", "data-duckdb"] : ["db-postgres-migrations"];
    case "infra":
      return ["devops-docker-compose", "devops-github-actions"];
  }
}

/** With no code to look at, the stack is whatever the problem statement asks for by name. */
export function statedTags(problem: string): string[] {
  const said: string[] = problem.toLowerCase().match(/[a-z]+/g) ?? [];
  return ["python", "pytest", "fastapi", "django", "flask"].filter((t) => said.includes(t));
}

const DEV_NAME: Record<string, [string, string]> = {
  frontend: ["fe", "Dev FE"],
  backend: ["be", "Dev BE"],
  data: ["data", "Dev Data"],
  infra: ["ops", "Dev DevOps"],
  fullstack: ["fs", "Dev Full-stack"],
};

const isTesting = (s: string) => s.startsWith("testing-");

/**
 * Build the proposed roster. `tags`/`lanes` come from ingestion (StackReport), `skills` from the skill roots.
 * Deterministic: same inputs, same roster.
 */
export function proposeRoster(o: {
  complexity: Complexity;
  tags: string[];
  lanes: Record<string, string[]>;
  skills: SkillInfo[];
  separateRoots?: boolean;
  developers?: number;
}): Roster {
  const score = o.complexity.score;
  const devs = Math.max(1, Math.min(4, o.developers ?? developersFor(score)));
  // The cap follows the team actually staffed: 2 developers chosen by the SME on a low-score project may still
  // run 2 tasks at once (coupling can lower it again).
  const { max, note } = maxParallelFor(score, o.complexity.signals.coupling, {
    ...(o.separateRoots ? { separateRoots: true } : {}),
    developers: devs,
  });
  const tags = new Set(o.tags.map((t) => t.toLowerCase()));
  const python = tags.has("python") || [...tags].some((t) => ["fastapi", "django", "flask", "pytest"].includes(t));
  const ml = o.complexity.signals.layers.includes("data_ml");

  // 1. Lanes in use: repo lanes first (measured), then the layers the problem needs.
  const laneTags: Record<string, string[]> = {};
  for (const l of LANES) if (o.lanes[l]?.length) laneTags[l] = [...o.lanes[l]!];
  for (const layer of o.complexity.signals.layers) {
    const l = LAYER_LANE[layer];
    laneTags[l] ??= [];
  }
  const used = LANES.filter((l) => l in laneTags);
  if (!used.length) laneTags.backend = [];
  const lanes = used.length ? used : (["backend"] as Lane[]);

  // 2. Skills per lane: skills whose stack_tags match the lane's tags, else lane defaults.
  const known = new Set(o.skills.map((s) => s.name));
  const laneSkills = (l: Lane): string[] => {
    const lt = new Set(laneTags[l] ?? []);
    const m = o.skills.filter((s) => !isTesting(s.name) && s.stackTags.some((t) => lt.has(t))).map((s) => s.name);
    const base = m.length ? m : defaultSkills(l, python, ml);
    return [...new Set(base)].filter((s) => known.has(s)).slice(0, 3);
  };

  // 3. Developers: one primary lane each. Fewer devs than lanes → the busiest lanes are primary and the rest
  //    become secondary skills; more devs than lanes → the lane with the most tags gets a second developer.
  const byWeight = [...lanes].sort(
    (a, b) => (laneTags[b]?.length ?? 0) - (laneTags[a]?.length ?? 0) || LANES.indexOf(a) - LANES.indexOf(b),
  );
  const primaries: string[] = [];
  if (devs === 1) primaries.push(lanes.length > 1 ? "fullstack" : byWeight[0]!);
  else for (let i = 0; i < devs; i++) primaries.push(byWeight[i % byWeight.length]!);
  const seen = new Map<string, number>();
  const developers: Seat[] = primaries.map((lane) => {
    const n = (seen.get(lane) ?? 0) + 1;
    seen.set(lane, n);
    const [slug, name] = DEV_NAME[lane]!;
    const primarySkills = lane === "fullstack" ? laneSkills(byWeight[0]!) : laneSkills(lane as Lane);
    const others = lanes.filter((l) => l !== lane && !(lane === "fullstack" && l === byWeight[0]));
    const covered = new Set(primaries.filter((p) => p !== lane));
    // Secondary skills: lanes no developer has as primary first (so every lane is covered), then the rest.
    const secondary = [...others.filter((l) => !covered.has(l)), ...others.filter((l) => covered.has(l))]
      .flatMap((l) => laneSkills(l).slice(0, 1))
      .filter((s) => !primarySkills.includes(s))
      .slice(0, 2);
    const suffix = primaries.filter((p) => p === lane).length > 1 ? ` ${n}` : "";
    return {
      id: `dev-${slug}-${String(n).padStart(2, "0")}`,
      role: "developer",
      profile: "developer",
      displayName: `${name}${suffix}`,
      modelProfile: "dev",
      lane: lane === "fullstack" ? "fullstack" : lane,
      skills: [...primarySkills, ...secondary],
    };
  });

  // 4. Governance seats.
  const testing = o.skills.filter((s) => isTesting(s.name) && s.stackTags.some((t) => tags.has(t))).map((s) => s.name);
  const qaSkills = testing.length
    ? testing
    : [python ? "testing-pytest" : "", lanes.includes("frontend") ? "testing-playwright" : ""].filter(
        (s) => s && known.has(s),
      );
  const gov = (s: Omit<Seat, "lane"> & { lane?: string | null }): Seat => ({ lane: null, ...s });
  const seats: Seat[] = [
    gov({
      id: "sm-01",
      role: "scrum_master",
      profile: "scrum-master",
      displayName: "Scrum Master",
      modelProfile: "cheap",
      skills: [],
    }),
    ...(score >= 3
      ? [
          gov({
            id: "architect-01",
            role: "architect",
            profile: "architect",
            displayName: "Architect",
            modelProfile: "architect",
            skills: known.has("docs-mermaid") ? ["docs-mermaid"] : [],
          }),
        ]
      : []),
    ...developers,
    gov({
      id: "qa-01",
      role: "qa",
      profile: "qa",
      displayName: "QA",
      modelProfile: "dev",
      skills: [...new Set(qaSkills)].slice(0, 3),
    }),
    gov({
      id: "verifier-01",
      role: "verifier",
      profile: "verifier",
      displayName: "Verifier",
      modelProfile: "judge",
      skills: [],
    }),
  ];
  return {
    score,
    developers: devs,
    maxParallel: Math.min(max, devs),
    couplingNote: note,
    lanes: Object.fromEntries(lanes.map((l) => [l, laneTags[l] ?? []])),
    seats,
  };
}
