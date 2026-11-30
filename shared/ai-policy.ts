/** User choices, never implicit safety quotas. null means no application limit. */
export interface AIExecutionPolicy {
  maxRequests?: number | null;
  maxToolCalls?: number | null;
  maxRevisions?: number | null;
  maxConcurrent?: number | null;
  outputTokens?: number | null;
  batchPages?: number | null;
  batchImages?: number | null;
  requestTimeoutMs?: number | null;
  maxRetries?: number | null;
}
export interface ModelCapacity {
  inputTokens?: number;
  outputTokens?: number;
  contextTokens?: number;
  source?: "service" | "user";
}
export interface ModelPolicy {
  model: string;
  execution: AIExecutionPolicy;
  capacity?: ModelCapacity;
}
export interface ApplicationPolicy {
  maxConcurrent?: number | null;
  backgroundConcurrent?: number | null;
  connectionTimeoutMs?: number | null;
  importTimeoutMs?: number | null;
  startupTimeoutMs?: number | null;
}
export const hasLimit = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
export class AILimitReached extends Error {
  readonly paused = true;
  partialText?: string;
  constructor(readonly kind: "requests" | "tools" | "revisions" | "output" | "waiting", readonly limit: number) {
    super(`已达到你设置的${{ requests: "模型请求次数", tools: "工具调用次数", revisions: "修订次数", output: "输出 Token", waiting: "请求等待毫秒数" }[kind]}上限（${limit}），进度已保留。调整设置后可继续。`);
    this.name = "AILimitReached";
  }
}
export class ExecutionBudget {
  requests = 0;
  tools = 0;
  revisions = 0;
  constructor(readonly policy: AIExecutionPolicy = {}) {}
  request = () => { this.consume("requests", this.policy.maxRequests); };
  tool = () => { this.consume("tools", this.policy.maxToolCalls); };
  revision = () => { this.consume("revisions", this.policy.maxRevisions); };
  private consume(kind: "requests" | "tools" | "revisions", limit?: number | null) {
    if (hasLimit(limit) && this[kind] >= limit) throw new AILimitReached(kind, limit);
    this[kind]++;
  }
}
export function operationSignal(signal: AbortSignal | undefined, timeout?: number | null) {
  const signals = [signal, hasLimit(timeout) ? AbortSignal.timeout(timeout) : undefined].filter(Boolean) as AbortSignal[];
  return signals.length ? AbortSignal.any(signals) : new AbortController().signal;
}
