import { createHash } from "node:crypto";
import type { KnowledgeRevision } from "../shared/types.ts";
import type { AIConfig } from "./ai-config.ts";
import type { Scheduler } from "./scheduler.ts";
import { LEARNING_CONTEXT_VERSION, prepareGuideBackground } from "./learning-background.ts";
import { portableContext } from "./portable-context.ts";

/** Prepare oversized final guides ahead of first use, at background priority. */
export class BackgroundPreparation {
  private pending = new Map<string, AbortController>();
  constructor(private config: AIConfig, private scheduler: Scheduler) {}
  prepare(revision: KnowledgeRevision) {
    if (!revision.checkpoint || revision.kind !== "guide" || revision.state !== "completed") return;
    const record = prepareGuideBackground(this.config.store, revision);
    const id = createHash("sha256").update(JSON.stringify([LEARNING_CONTEXT_VERSION, record, revision.settings])).digest("hex");
    if (this.pending.has(id) || this.config.store.get<{ state: string }>("backgroundPreparation", id)?.state === "completed") return;
    const controller = new AbortController(); this.pending.set(id, controller);
    const save = (state: string, extra = {}) => this.config.store.put("backgroundPreparation", { id, revisionId: revision.id, state, updatedAt: new Date().toISOString(), ...extra });
    save("queued");
    void (async () => {
      let release: (() => void) | undefined;
      try {
        release = await this.scheduler.acquire(controller.signal, true);
        await portableContext(this.config, revision.settings, revision.checkpoint, [], 8000, controller.signal, { onProgress: progress => save("preparing", { progress }) });
        save("completed");
      } catch (error) {
        save(controller.signal.aborted ? "stopped" : "failed", { error: error instanceof Error ? error.message : "背景准备未完成" });
      } finally { release?.(); this.pending.delete(id); }
    })();
  }
  close() { for (const controller of this.pending.values()) controller.abort(); }
}
