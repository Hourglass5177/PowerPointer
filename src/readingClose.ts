import type { ReadingSession } from "../shared/types.ts";
export interface ClosingWindow { id: string; branch: boolean; targets: string[]; error?: string }
const storageKey = "pointer-closing-windows";
/** Hide first; retry the idempotent deletion independently of the dialog lifetime. */
export class ReadingClosures {
  readonly jobs = new Map<string, ClosingWindow>();
  private running = new Map<string, Promise<void>>();
  constructor(readonly closed: Set<string>, private remove: (id: string, branch: boolean) => Promise<{closed: string[]}>, private changed: () => void,
    private storage?: Pick<Storage, "getItem" | "setItem">) {
    try {
      for (const job of JSON.parse(storage?.getItem(storageKey) || "[]")) {
        if (typeof job.id !== "string" || !Array.isArray(job.targets) || !job.targets.every((id: unknown) => typeof id === "string")) continue;
        this.jobs.set(job.id, job); for (const id of job.targets) closed.add(id);
      }
    } catch {}
  }
  private publish() {
    try { this.storage?.setItem(storageKey, JSON.stringify([...this.jobs.values()])); } catch {}
    this.changed();
  }
  close(id: string, branch: boolean, sessions: Pick<ReadingSession, "id" | "parentId">[]) {
    const targets = new Set([id]);
    if (branch) {
      let added = true;
      while (added) { added = false; for (const s of sessions) if (s.parentId && targets.has(s.parentId) && !targets.has(s.id)) { targets.add(s.id); added = true; } }
    }
    const previous = this.jobs.get(id);
    if (previous) for (const target of previous.targets) targets.add(target);
    for (const target of targets) this.closed.add(target);
    this.jobs.set(id, Object.assign(previous || {id, branch, targets: []}, {branch: branch || !!previous?.branch, targets: [...targets]}));
    this.publish();
    return this.retry(id);
  }
  retry(id: string): Promise<void> {
    const existing = this.running.get(id); if (existing) return existing;
    const job = this.jobs.get(id); if (!job) return Promise.resolve();
    job.error = undefined; this.publish();
    const work = Promise.resolve().then(() => this.remove(id, job.branch)).then(result => {
      for (const target of result.closed) this.closed.add(target);
      this.jobs.delete(id);
    }).catch(error => { job.error = error instanceof Error ? error.message : String(error); })
      .finally(() => { this.running.delete(id); this.publish(); });
    this.running.set(id, work); return work;
  }
  resume() { for (const id of this.jobs.keys()) void this.retry(id); }
}
