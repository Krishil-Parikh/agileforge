// Autopilot stands in for the SME on routine gates only: the team, the documents, the sprint plan and deadlocked
// debate questions. Anything that touches the machine, money or the main branch always waits for a person.
import { answerQuestion } from "./commands.ts";
import type { WorkspaceHub } from "./hub.ts";
import type { WireMessage } from "./wire.ts";

const ROUTINE = new Set(["sprint_plan", "debate_deadlock"]);

export function openQuestions(messages: WireMessage[]): WireMessage[] {
  const answered = new Set(messages.map((m) => m.answersQuestion).filter(Boolean));
  return messages.filter((m) => m.question && !answered.has(m.question.id));
}

export function routineAnswer(m: WireMessage, kindOf: (id: string) => string | undefined): string | null {
  const q = m.question!;
  if (q.id.startsWith("team-") || q.id.startsWith("docs-")) return "Approve";
  return ROUTINE.has(kindOf(q.id) ?? "") ? (q.recommended ?? q.options?.[0] ?? null) : null;
}

export function attachAutopilot(hub: WorkspaceHub): void {
  const tried = new Set<string>();
  hub.watch(() => {
    if (!hub.autopilot || !hub.sources) return;
    void hub.current().then(async (s) => {
      for (const m of openQuestions(s.messages)) {
        const id = m.question!.id;
        const text = routineAnswer(m, (q) => hub.sources!.approvals.find((a) => a.id === q)?.kind);
        if (!text || tried.has(id)) continue;
        tried.add(id);
        await answerQuestion(hub, id, text).then(
          () => hub.touch(),
          () => tried.delete(id),
        );
      }
    });
  });
}
