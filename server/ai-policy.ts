import { z } from "zod";
import type { Store } from "./store.ts";
import type { ApplicationPolicy, ModelPolicy } from "../shared/ai-policy.ts";
import { Scheduler } from "./scheduler.ts";
export const optionalLimit = z.number().int().positive().nullable().optional();
export const executionPolicySchema = z.object({
  maxRequests: optionalLimit, maxToolCalls: optionalLimit, maxRevisions: optionalLimit,
  maxConcurrent: optionalLimit, outputTokens: optionalLimit, batchPages: optionalLimit,
  batchImages: optionalLimit, requestTimeoutMs: optionalLimit,
  maxRetries: z.number().int().nonnegative().nullable().optional(),
}).strict();
export const capacitySchema = z.object({
  inputTokens: z.number().int().positive().optional(), outputTokens: z.number().int().positive().optional(),
  contextTokens: z.number().int().positive().optional(), source: z.enum(["service", "user"]).optional(),
});
export const applicationPolicySchema = z.object({
  maxConcurrent: optionalLimit, backgroundConcurrent: optionalLimit, connectionTimeoutMs: optionalLimit,
  importTimeoutMs: optionalLimit, startupTimeoutMs: optionalLimit,
}).strict();
export function modelPolicy(store: Store, connectionId: string, model: string): ModelPolicy {
  return store.get<ModelPolicy>("aiModelPolicy", JSON.stringify([connectionId, model])) || { model, execution: {} };
}
export function applicationPolicy(store: Store): ApplicationPolicy {
  const { id: _, ...policy } = store.get<ApplicationPolicy & { id?: string }>("applicationPolicy", "runtime") || {};
  return policy;
}
const modelQueues = new WeakMap<Store, Map<string, Scheduler>>();
export function refreshModelQueues(store: Store) { for (const queue of modelQueues.get(store)?.values() || []) queue.refresh(); }
export function acquireModelSlot(store: Store, connectionId: string, model: string, signal: AbortSignal) {
  let queues = modelQueues.get(store); if (!queues) { queues = new Map(); modelQueues.set(store, queues); }
  const key = JSON.stringify([connectionId, model]);
  let queue = queues.get(key);
  if (!queue) { queue = new Scheduler(Infinity, Infinity, () => ({ maxConcurrent: modelPolicy(store, connectionId, model).execution.maxConcurrent })); queues.set(key, queue); }
  return queue.acquire(signal);
}
