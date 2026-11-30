import type { Store } from "./store.ts";
import type { Source } from "../shared/types.ts";

export interface GuideSubmissionResult {
  revisionId?: string;
  state?: string;
  issues?: string[];
  error?: string;
  message?: string;
}
export interface GuideSubmissionFeedback { draft: string; result: GuideSubmissionResult }

/** Submitting through MCP is immediate; review belongs to the application's live turn. */
export class GuideSubmissions {
  private controller = new AbortController();
  private jobs: { id: string; running: boolean; delivered: boolean; promise: Promise<GuideSubmissionFeedback> }[] = [];
  constructor(private store: Store, private runId: string, private review: (text: string, sources: Source[], signal: AbortSignal) => Promise<GuideSubmissionResult>) {}
  get pending() { return this.jobs.some(j => j.running); }
  submit(id: string, text: string, sources: Source[], signal: AbortSignal) {
    const existing = this.jobs.find(j => j.id === id);
    const previous = this.jobs.at(-1)?.promise;
    const accepted = (jobId: string) => ({ jobId, accepted: true, state: "reviewing", message: "完整改稿已收到，应用正在后台审稿。请结束本轮工具调用，不要重复提交或轮询；应用会等待审稿结束，再将结果交回当前对话。尚未采用。" });
    if (existing) return accepted(existing.id);
    const record = { id, runId: this.runId, text, sources, state: "reviewing", createdAt: new Date().toISOString() };
    this.store.put("guideSubmission", record);
    const activeSignal = AbortSignal.any([signal, this.controller.signal]);
    const job = { id, running: true, delivered: false, promise: undefined as unknown as Promise<GuideSubmissionFeedback> };
    job.promise = Promise.resolve().then(async () => {
      await previous?.catch(() => {});
      let result: GuideSubmissionResult;
      try { activeSignal.throwIfAborted(); result = await this.review(text, sources, activeSignal); }
      catch (e) { result = { state: activeSignal.aborted ? "stopped" : "failed", error: activeSignal.aborted ? "已停止审稿，提交的草稿已保留" : e instanceof Error ? e.message : "审稿失败，提交的草稿已保留" }; }
      this.store.put("guideSubmission", { ...record, state: result.state, result, updatedAt: new Date().toISOString() });
      this.store.put("aiToolReceipt", { id, runId: this.runId, result: { text: JSON.stringify(result) } });
      job.running = false;
      return { draft: text, result };
    });
    this.jobs.push(job);
    return accepted(id);
  }
  async settle() {
    const jobs = this.jobs.filter(j => !j.delivered);
    jobs.forEach(j => { j.delivered = true; });
    return Promise.all(jobs.map(j => j.promise));
  }
  close() { this.controller.abort(); }
}
