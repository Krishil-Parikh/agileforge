// Background re-embed (plan P7-09b): when the active embedder changes or first appears, embed every chunk that
// has no vector for the current model, in small batches. Search uses only current-model vectors, so it keeps
// working (keyword-heavy) while this runs. Stale vectors from older models are pruned once coverage is complete.
import type { Embedder } from "./retrieve.ts";
import type { MemoryStore } from "./store.ts";

export interface ReembedReport {
  model: string | null;
  embedded: number;
  remaining: number;
  pruned: number;
}

export async function reembed(
  store: MemoryStore,
  embedder: Embedder,
  opts: { batch?: number; maxBatches?: number; signal?: AbortSignal } = {},
): Promise<ReembedReport> {
  const batch = opts.batch ?? 32;
  const probe = await embedder.embed(["probe"]);
  if (!probe.vectors || !probe.model) return { model: null, embedded: 0, remaining: store.count(), pruned: 0 };
  const model = probe.model;
  let embedded = 0;
  for (let i = 0; i < (opts.maxBatches ?? Number.POSITIVE_INFINITY); i++) {
    if (opts.signal?.aborted) break;
    const todo = store.missingVectors(model, batch);
    if (!todo.length) break;
    const r = await embedder.embed(todo.map((c) => `${c.heading}\n${c.text}`));
    if (!r.vectors || r.model !== model) break; // embedder changed mid-run; the next run restarts cleanly
    store.putVectors(
      model,
      todo.map((c, j) => ({ chunkId: c.id, vec: r.vectors![j]! })),
    );
    embedded += todo.length;
  }
  const remaining = store.missingVectors(model, 1_000_000).length;
  let pruned = 0;
  if (!remaining) {
    pruned = store.db.run("DELETE FROM vectors WHERE embed_model <> ?", [model]).changes;
    store.setMeta("embed_model", model);
  }
  return { model, embedded, remaining, pruned };
}
