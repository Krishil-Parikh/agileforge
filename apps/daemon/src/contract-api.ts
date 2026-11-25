// Contract API bridge (plan P10-06): /internal/projects/:id/contracts serves the worker contract tools
// (propose / latest / accept / reject / check). Everything heavy lives in @agileforge/orchestrator
// (contract-sync); this module only authenticates and maps. Owner: apps/daemon.

import { ContractLedger } from "@agileforge/contracts";
import type { LLMClient } from "@agileforge/llm";
import type { ProjectHub } from "@agileforge/orchestrator";
import {
  acceptContract,
  checkContract,
  proposeContract,
  rejectContract,
  type SyncDeps,
} from "@agileforge/orchestrator";
import { NotFoundError } from "@agileforge/shared";
import type { HttpRouter } from "./http.ts";
import { json } from "./http.ts";

export interface ContractApiDeps {
  hub: ProjectHub;
  llm: LLMClient;
  who: (req: Request) => { projectId: string; agentId: string } | undefined;
}

export function contractApiRoutes(r: HttpRouter, deps: ContractApiDeps): void {
  r.post("/internal/projects/:id/contracts", async (req, p) => {
    const w = deps.who(req);
    if (!w || w.projectId !== p.id) throw new NotFoundError("worker token", p.id ?? "");
    const rt = deps.hub.get(p.id!);
    const body = (await req.json()) as {
      action: string;
      name?: string;
      kind?: string;
      spec?: string;
      consumers?: string[];
      id?: string;
      note?: string;
      root?: string;
    };
    const sync: SyncDeps = { llm: deps.llm };
    switch (body.action) {
      case "propose":
        return json(
          proposeContract(rt, sync, {
            name: String(body.name),
            kind: (body.kind ?? "api_contract") as never,
            ownerAgentId: w.agentId,
            consumerAgentIds: body.consumers ?? [],
            spec: String(body.spec),
          }),
        );
      case "latest":
        return json(new ContractLedger(rt.store).latest(rt.id, String(body.name)));
      case "accept":
        return json({ status: acceptContract(rt, String(body.id), w.agentId).status });
      case "reject": {
        const { contract, escalated } = await rejectContract(
          rt,
          sync,
          String(body.id),
          w.agentId,
          String(body.note ?? ""),
        );
        return json({ status: contract.status, escalated });
      }
      case "check":
        return json(await checkContract(rt, String(body.id), String(body.root ?? rt.project.repo_path)));
      default:
        throw new NotFoundError("contract action", String(body.action));
    }
  });
}
