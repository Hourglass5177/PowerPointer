import { setTimeout as delay } from "node:timers/promises";
import { aiFailure, type AIRetryStatus } from "../shared/ai-errors.ts";

// Codex reference: openai/codex sdk/python/src/openai_codex/retry.py and
// codex-rs/core/src/responses_retry.rs (bounded retries, jitter, visible progress).
export interface RetryOptions {
  maxRetries?: number | null;
  random?: () => number;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}
export async function retryAI<T>(operation: () => Promise<T>, signal: AbortSignal, onRetry: (status?: AIRetryStatus) => void, options: RetryOptions = {}): Promise<T> {
  const maxRetries = options.maxRetries === undefined ? 4 : options.maxRetries;
  const wait = options.wait || ((ms, signal) => delay(ms, undefined, { signal }));
  try {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try { return await operation(); }
      catch (error) {
        signal.throwIfAborted();
        if ((error as { retryable?: boolean })?.retryable === false || !aiFailure(error).retryable) throw error;
        if (maxRetries !== null && attempt >= maxRetries)
          throw Object.assign(new Error(`${aiFailure(error).message}自动重试 ${maxRetries} 次后仍未恢复，已完成的分析已保留，可稍后继续。`, { cause: error }), { retryable: false });
        const ms = Math.round(Math.min(30000, 1000 * 2 ** Math.min(attempt, 5) * (.8 + (options.random || Math.random)() * .4)));
        onRetry({ attempt: attempt + 1, maxRetries, nextRetryAt: new Date(Date.now() + ms).toISOString(), message: aiFailure(error).message });
        await wait(ms, signal);
      }
    }
  } finally { onRetry(undefined); }
}
