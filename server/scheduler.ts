import type { ApplicationPolicy } from "../shared/ai-policy.ts";
/** Queues only when the user selected a concurrency limit. */
export class Scheduler {
  private running = 0;
  private backgroundRunning = 0;
  private queue: {
    background: boolean;
    signal: AbortSignal;
    start: () => void;
    cancel: () => void;
  }[] = [];
  constructor(readonly concurrency = Infinity, readonly backgroundConcurrency = Infinity, private policy?: () => ApplicationPolicy) {}
  refresh() { this.pump(); }
  acquire(signal: AbortSignal, background = false): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(Error("已停止"));
        return;
      }
      const entry = {
        background,
        signal,
        start: () => {
          signal.removeEventListener("abort", entry.cancel);
          this.running++;
          if (background) this.backgroundRunning++;
          let released = false;
          resolve(() => {
            if (!released) {
              released = true;
              this.running--;
              if (background) this.backgroundRunning--;
              this.pump();
            }
          });
        },
        cancel: () => {
          this.queue = this.queue.filter((x) => x !== entry);
          reject(Error("已停止"));
        },
      };
      signal.addEventListener("abort", entry.cancel, { once: true });
      this.queue.push(entry);
      this.pump();
    });
  }
  private pump() {
    this.queue.sort((a, b) => Number(a.background) - Number(b.background));
    const policy = this.policy?.();
    const concurrency = this.policy ? policy?.maxConcurrent ?? Infinity : this.concurrency;
    const background = this.policy ? policy?.backgroundConcurrent ?? Infinity : this.backgroundConcurrency;
    while (this.running < concurrency && this.queue.length) {
      const index = this.queue.findIndex(e => !e.background || this.backgroundRunning < background);
      if (index < 0) break;
      this.queue.splice(index, 1)[0].start();
    }
  }
}
