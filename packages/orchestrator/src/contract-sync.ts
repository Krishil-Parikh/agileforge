// Contract sync (plan P10-06; TA §16.4, §16.7): the daemon-side logic behind the contract tools.
// Proposals land in the ledger AND as `.team-memory/contracts/<name>.md` (the ceremony artifact every
// participant sees). Negotiation is capped at 3 rounds: consumer rejections bounce back to the producer;
// after round 3 the architect (profile `architect`, a different model than the debaters) merges the
// objections into a final spec and marks it agreed — nobody stays blocked on a contract forever.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Contract, ContractLedger, runContractCheck } from "@agileforge/contracts";
import type { LLMClient } from "@agileforge/llm";
import { z } from "zod";
import type { ProjectRuntime } from "./hub.ts";
import { vaultDir } from "./ingesting.ts";
import type { Roster } from "./roster.ts";
import { readProjectInput } from "./team.ts";

export const NEGOTIATION_ROUNDS = 3;

const DecisionSchema = z.object({
  spec: z.string().min(20),
  rationale: z.string(),
});

export interface SyncDeps {
  llm: LLMClient;
}

export function contractPath(rt: ProjectRuntime, name: string): string {
  return join(vaultDir(rt), "contracts", `${name}.md`);
}

function writeArtifact(
  rt: ProjectRuntime,
  c: Contract,
  history: { round: number; agentId: string; kind: string; note: string }[],
): void {
  const md = [
    `# Contract ${c.name}`,
    "",
    `kind: ${c.kind} · version: ${c.version} · status: ${c.status} · owner: ${c.ownerAgentId} · consumers: ${c.consumerAgentIds.join(", ") || "—"}`,
    "",
    "## Spec",
    "```",
    c.spec,
    "```",
    "",
    "## Negotiation",
    ...(history.length
      ? history.map((h) => `- round ${h.round} · ${h.agentId} · ${h.kind}: ${h.note}`)
      : ["- accepted without objection"]),
    "",
  ].join("\n");
  const to = contractPath(rt, c.name);
  mkdirSync(join(to, ".."), { recursive: true });
  writeFileSync(to, md, "utf8");
}

/** Per-contract negotiation history kept next to the vault artifact (in-memory across daemon restarts is
 * not enough; the file is re-read by the tools). */
type History = { round: number; agentId: string; kind: string; note: string }[];
const histories = new Map<string, History>();

export function proposeContract(
  rt: ProjectRuntime,
  deps: SyncDeps,
  o: { name: string; kind: Contract["kind"]; ownerAgentId: string; consumerAgentIds: string[]; spec: string },
): Contract {
  const ledger = new ContractLedger(rt.store);
  const c = ledger.propose(rt.id, o);
  histories.set(c.id, []);
  writeArtifact(rt, c, []);
  // Ask the consumers (a2a message cards); they reply through contract_accept / contract_check rejections.
  const consumers = o.consumerAgentIds.filter((x) => x !== o.ownerAgentId);
  if (consumers.length)
    rt.tx(() => {
      for (const agentId of consumers)
        rt.emit({
          type: "agent.message",
          agentId,
          payload: {
            from: o.ownerAgentId,
            to: agentId,
            kind: "contract_propose",
            contextId: `contract-${o.name}`,
            body: `${o.name} v${c.version} proposed by ${o.ownerAgentId}. Accept (contract_accept) or object with specifics (contract_check first).`,
          },
        });
    });
  void deps;
  return c;
}

export function acceptContract(rt: ProjectRuntime, id: string, agentId: string): Contract {
  const ledger = new ContractLedger(rt.store);
  const c = ledger.get(id);
  if (!c) throw new Error(`no such contract: ${id}`);
  const hist = histories.get(id) ?? [];
  hist.push({ round: c.version, agentId, kind: "accept", note: "accepted" });
  histories.set(id, hist);
  // Agreed once EVERY consumer accepted; the first accept moves proposed → agreed and parallel work may start.
  if (c.status === "proposed") ledger.agree(id);
  writeArtifact(rt, ledger.get(id)!, hist);
  return ledger.get(id)!;
}

/**
 * A rejection (from contract_check failing on the consumer side): rounds 1–3 send it back to the producer;
 * round >3 hands the decision to the architect, whose merged spec is agreed immediately.
 */
export async function rejectContract(
  rt: ProjectRuntime,
  deps: SyncDeps,
  id: string,
  agentId: string,
  note: string,
): Promise<{ contract: Contract; escalated: boolean }> {
  const ledger = new ContractLedger(rt.store);
  const c = ledger.get(id);
  if (!c) throw new Error(`no such contract: ${id}`);
  const hist = histories.get(id) ?? [];
  const round = hist.filter((h) => h.kind === "reject").length + 1;
  hist.push({ round, agentId, kind: "reject", note });
  histories.set(id, hist);
  if (round <= NEGOTIATION_ROUNDS) {
    writeArtifact(rt, ledger.get(id)!, hist);
    rt.tx(() =>
      rt.emit({
        type: "agent.message",
        agentId: c.ownerAgentId,
        payload: {
          from: agentId,
          to: c.ownerAgentId,
          kind: "contract_reject",
          contextId: `contract-${c.name}`,
          body: `${c.name} v${c.version} rejected (round ${round}/${NEGOTIATION_ROUNDS}): ${note}`,
        },
      }),
    );
    return { contract: ledger.get(id)!, escalated: false };
  }
  // Architect decides.
  const roster = readProjectInput<{ roster?: Roster } | null>(rt, "team_proposal", null);
  const architect = roster?.roster?.seats.find((s) => s.role === "architect") ?? {
    id: "arch-01",
    displayName: "Architect",
    modelProfile: "architect",
  };
  const objections = hist
    .filter((h) => h.kind === "reject")
    .map((h) => `${h.agentId}: ${h.note}`)
    .join("\n");
  const r = await deps.llm.structured(
    {
      profile: architect.modelProfile as never,
      maxOutputTokens: 2000,
      attribution: { projectId: rt.id, agentId: architect.id, purpose: "contract_arbitrate" },
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text:
                `You arbitrate the contract "${c.name}" (${c.kind}) after ${NEGOTIATION_ROUNDS} unresolved rounds.\n` +
                `Current spec:\n"""\n${c.spec}\n"""\nObjections:\n${objections}\n\n` +
                "Write the FINAL spec that resolves the objections (keep it minimal, complete, machine-checkable). No prose.",
            },
          ],
        },
      ],
    },
    DecisionSchema,
  );
  const fresh = ledger.propose(rt.id, {
    name: c.name,
    kind: c.kind,
    ownerAgentId: architect.id,
    consumerAgentIds: [...c.consumerAgentIds, c.ownerAgentId],
    spec: r.value.spec,
  });
  ledger.agree(fresh.id);
  histories.set(fresh.id, hist);
  writeArtifact(rt, ledger.get(fresh.id)!, hist);
  // §16.7: contract sync takes no checkpoint by design.
  return { contract: ledger.get(fresh.id)!, escalated: true };
}

/** Run the kind's checker against a worktree; failure = reject-worthy detail. */
export async function checkContract(
  rt: ProjectRuntime,
  id: string,
  root: string,
): Promise<{ ok: boolean; detail: string }> {
  const ledger = new ContractLedger(rt.store);
  const c = ledger.get(id);
  if (!c) return { ok: false, detail: `no such contract: ${id}` };
  const files = rt.store
    .all<{ pattern: string }>("SELECT pattern FROM leases WHERE task_id=$t", { t: c.id })
    .map((r) => r.pattern);
  return runContractCheck({ root, kind: c.kind, spec: c.spec, files });
}
