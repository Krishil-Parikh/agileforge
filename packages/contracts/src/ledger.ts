// The commitment ledger (plan P10-04; TA §16.4): a contract is a machine-checkable promise between agents.
// Lifecycle proposed → agreed → fulfilled (producer merged) → verified (consumer merged + check green), or
// broken — a broken check raises an integration task and re-proposes the next version. Store-backed; the
// scheduler's parallel gate asks this ledger whether a shared contract is agreed (§16.2 step 3).

import { newId } from "@agileforge/shared";
import type { ContractKind, ContractRow, ContractStatus, Store } from "@agileforge/store";

export interface Contract {
  id: string;
  projectId: string;
  name: string;
  kind: ContractKind;
  version: number;
  ownerAgentId: string;
  consumerAgentIds: string[];
  spec: string;
  status: ContractStatus;
  verifiedSha: string | null;
  updatedAt: number;
}

export const TRANSITIONS: Record<ContractStatus, ContractStatus[]> = {
  proposed: ["agreed", "broken"],
  agreed: ["fulfilled", "broken", "proposed"], // proposed = superseded by a re-negotiation
  fulfilled: ["verified", "broken"],
  verified: ["broken"],
  broken: ["proposed"], // re-negotiation opens version+1
};

export class ContractError extends Error {}

function rowToContract(r: ContractRow): Contract {
  return {
    id: r.id,
    projectId: r.project_id,
    name: r.name,
    kind: r.kind,
    version: r.version,
    ownerAgentId: r.owner_agent_id,
    consumerAgentIds: JSON.parse(r.consumer_agent_ids_json) as string[],
    spec: r.spec,
    status: r.status,
    verifiedSha: r.verified_sha,
    updatedAt: r.updated_at,
  };
}

export class ContractLedger {
  constructor(private readonly store: Store) {}

  get(id: string): Contract | null {
    const r = this.store.get<ContractRow>("SELECT * FROM contracts WHERE id=$i", { i: id });
    return r ? rowToContract(r) : null;
  }

  /** The newest row named `name` (any status), or null. */
  latest(projectId: string, name: string): Contract | null {
    const r = this.store.get<ContractRow>(
      "SELECT * FROM contracts WHERE project_id=$p AND name=$n ORDER BY version DESC LIMIT 1",
      { p: projectId, n: name },
    );
    return r ? rowToContract(r) : null;
  }

  all(projectId: string): Contract[] {
    return this.store
      .all<ContractRow>("SELECT * FROM contracts WHERE project_id=$p ORDER BY name, version", { p: projectId })
      .map(rowToContract);
  }

  /** `name` is agreed for parallel work iff its newest version has status agreed or fulfilled. */
  isAgreed(projectId: string, name: string): boolean {
    const c = this.latest(projectId, name);
    return !!c && (c.status === "agreed" || c.status === "fulfilled");
  }

  propose(
    projectId: string,
    o: { name: string; kind: ContractKind; ownerAgentId: string; consumerAgentIds: string[]; spec: string },
  ): Contract {
    const prev = this.latest(projectId, o.name);
    const row: ContractRow = {
      id: newId("ctr"),
      project_id: projectId,
      name: o.name,
      kind: o.kind,
      version: (prev?.version ?? 0) + 1,
      owner_agent_id: o.ownerAgentId,
      consumer_agent_ids_json: JSON.stringify([...new Set(o.consumerAgentIds)]),
      spec: o.spec,
      status: "proposed",
      verified_sha: null,
      updated_at: Date.now(),
    };
    this.store.run(
      `INSERT INTO contracts (id, project_id, name, kind, version, owner_agent_id, consumer_agent_ids_json, spec, status, verified_sha, updated_at)
       VALUES ($id, $p, $n, $k, $v, $o, $c, $s, 'proposed', NULL, $t)`,
      {
        id: row.id,
        p: row.project_id,
        n: row.name,
        k: row.kind,
        v: row.version,
        o: row.owner_agent_id,
        c: row.consumer_agent_ids_json,
        s: row.spec,
        t: row.updated_at,
      },
    );
    return rowToContract(row);
  }

  moveTo(id: string, to: ContractStatus, verifiedSha: string | null = null): Contract {
    const c = this.get(id);
    if (!c) throw new ContractError(`no such contract: ${id}`);
    if (!TRANSITIONS[c.status].includes(to))
      throw new ContractError(`illegal ${c.status} → ${to} for ${c.name}@${c.version}`);
    this.store.run(
      "UPDATE contracts SET status=$s, verified_sha=COALESCE($v, verified_sha), updated_at=$t WHERE id=$i",
      {
        s: to,
        v: verifiedSha,
        t: Date.now(),
        i: id,
      },
    );
    return this.get(id)!;
  }

  agree(id: string): Contract {
    return this.moveTo(id, "agreed");
  }
  fulfill(id: string): Contract {
    return this.moveTo(id, "fulfilled");
  }
  verify(id: string, sha: string): Contract {
    return this.moveTo(id, "verified", sha);
  }

  /** A failed check breaks the promise; the caller raises the integration task (§16.4). */
  break(id: string): Contract {
    return this.moveTo(id, "broken");
  }

  /** Consumers must accept before work starts on an agreed pair (contract_accept tool). */
  consumers(id: string): string[] {
    return this.get(id)?.consumerAgentIds ?? [];
  }
}
