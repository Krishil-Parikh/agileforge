// The merge queue (plan P9-05; TA §17.2): one candidate at a time, FIFO, with position visibility for the Git
// screen and re-entry for reopened tasks. Pure bookkeeping — the integrator drives it around probe →
// candidate → QA → fast-forward, and QA failures/conflicts push the task back for a debugging pass.
export interface MergeQueueItem {
  taskId: string;
  branch: string;
  agentId: string;
  queuedAt: number;
  attempts: number;
}

export interface MergeQueueView {
  current: { taskId: string; branch: string; attempts: number } | null;
  queue: { taskId: string; agentId: string; position: number }[];
}

export class MergeQueue {
  private items: MergeQueueItem[] = [];
  private current: MergeQueueItem | null = null;

  enqueue(item: Omit<MergeQueueItem, "attempts"> & { attempts?: number }): { position: number; deduped: boolean } {
    const existing = this.items.find((x) => x.taskId === item.taskId);
    if (existing) return { position: this.position(existing.taskId)!, deduped: true };
    this.items.push({ ...item, attempts: item.attempts ?? 0 });
    return { position: this.items.length, deduped: false };
  }

  /** Claim the head of the line (returns null when busy or empty). */
  begin(): MergeQueueItem | null {
    if (this.current || !this.items.length) return null;
    this.current = this.items.shift()!;
    this.current.attempts += 1;
    return this.current;
  }

  /** Release the claimed item; `reopen` pushes it to the back of the line for a debugging pass. */
  finish(reopen = false): void {
    const done = this.current;
    this.current = null;
    if (reopen && done) this.items.push(done);
  }

  position(taskId: string): number | null {
    if (this.current?.taskId === taskId) return 0;
    const i = this.items.findIndex((x) => x.taskId === taskId);
    return i < 0 ? null : i + 1;
  }

  drop(taskId: string): boolean {
    const before = this.items.length;
    this.items = this.items.filter((x) => x.taskId !== taskId);
    return this.items.length < before;
  }

  view(): MergeQueueView {
    return {
      current: this.current
        ? { taskId: this.current.taskId, branch: this.current.branch, attempts: this.current.attempts }
        : null,
      queue: this.items.map((x, i) => ({ taskId: x.taskId, agentId: x.agentId, position: i + 1 })),
    };
  }

  get size(): number {
    return this.items.length + (this.current ? 1 : 0);
  }
}
