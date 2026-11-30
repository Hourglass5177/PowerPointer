import { randomUUID } from "node:crypto";
import { z } from "zod";
import { builtinAssistants, defaultEffort, modelEfforts, modelKey, withPresetEfforts, type AIConnection, type AIUserPreferences, type AssistantProfile, type AIMemory, type AIUsage } from "../shared/ai.ts";
import type { AIModel, AISettings } from "../shared/types.ts";
import { Store } from "./store.ts";
import { Codex, CodexConnectionError, redact } from "./codex.ts";
import { SecretVault } from "./ai-vault.ts";
import { discoverModels, invokeProvider, serviceUrl } from "./ai-provider.ts";
import { applicationPolicy, applicationPolicySchema, capacitySchema, executionPolicySchema, modelPolicy, refreshModelQueues } from "./ai-policy.ts";
import { operationSignal } from "../shared/ai-policy.ts";

export const settingsSchema = z.object({ connectionId: z.string().optional(), model: z.string().optional(), assistantId: z.string().optional(), reasoningEffort: z.string().optional(), agentTools: z.boolean().optional(), webSearch: z.boolean().optional(), textOnly: z.boolean().optional() });
const capability = z.union([z.boolean(), z.literal("unknown")]);
const modelSchema = z.object({ model: z.string().min(1), displayName: z.string(), description: z.string().optional(), isDefault: z.boolean().default(false), inputModalities: z.array(z.string()).optional(), defaultReasoningEffort: z.string().trim().default(""), supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string().trim(), description: z.string() })).transform(list => list.filter(e => e.reasoningEffort)).default([]), capabilities: z.object({ vision: capability, tools: capability, reasoning: capability }).optional(), contextWindow: z.number().int().positive().optional(), capacity: capacitySchema.optional(), custom: z.boolean().optional() });
const connectionSchema = z.object({ name: z.string().trim().min(1), protocol: z.enum(["codex", "openai", "compatible", "anthropic", "gemini"]), preset: z.string().optional(), baseUrl: z.string(), enabled: z.boolean(), models: z.array(modelSchema), defaultModel: z.string().optional(), codexPath: z.string().optional(), apiKey: z.string().optional() });
const assistantSchema = z.object({ name: z.string().trim().min(1), description: z.string(), prompt: z.string(), style: z.string(), settings: settingsSchema, scope: z.enum(["page", "nearby", "full"]), tools: z.array(z.enum(["course", "notes", "web", "artifacts"])), mcpToolIds: z.array(z.string()) });
export class AIConfig {
  readonly vault: SecretVault;
  constructor(readonly store: Store, readonly codex: Codex, readonly notify: () => void) {
    this.vault = new SecretVault(store);
    codex.connectionTimeout = () => this.applicationPolicy().connectionTimeoutMs;
    codex.policyForModel = model => this.modelPolicy("codex", model).execution;
    const now = new Date().toISOString();
    if (!store.get("aiConnection", "codex")) store.put("aiConnection", { id: "codex", name: "Codex 订阅", protocol: "codex", baseUrl: "", enabled: true, models: [], createdAt: now, updatedAt: now } satisfies AIConnection);
    const executable = store.get<AIConnection>("aiConnection", "codex")?.codexPath;
    if (executable) codex.useExecutable(executable);
    for (const assistant of builtinAssistants()) if (!store.get("aiAssistant", assistant.id)) store.put("aiAssistant", assistant);
  }
  connections() { return this.store.all<AIConnection>("aiConnection").map(c => ({ ...withPresetEfforts(c), hasKey: this.vault.has(c.id) })); }
  connection(id = "codex") { const c = this.connections().find(c => c.id === id); if (!c) throw Error("模型连接不存在"); return c; }
  modelPolicy(connectionId: string, model: string) { return modelPolicy(this.store, connectionId, model); }
  applicationPolicy() { return applicationPolicy(this.store); }
  saveApplicationPolicy(input: unknown) { const policy = applicationPolicySchema.parse(input); this.store.put("applicationPolicy", { id: "runtime", ...policy }); refreshModelQueues(this.store); this.notify(); return policy; }
  saveModelPolicy(connectionId: string, input: unknown) {
    this.connection(connectionId);
    const policy = z.object({ model: z.string().min(1), execution: executionPolicySchema, capacity: capacitySchema.optional() }).strict().parse(input);
    if (policy.capacity) policy.capacity.source = "user";
    this.store.put("aiModelPolicy", { id: JSON.stringify([connectionId, policy.model]), ...policy }); refreshModelQueues(this.store); this.notify(); return policy;
  }
  async saveConnection(id: string | undefined, input: unknown) {
    const v = connectionSchema.parse(input), old = id ? this.connection(id) : undefined;
    if (v.protocol === "codex" && id !== "codex") throw Error("Codex 订阅使用内置连接");
    if (id === "codex" && v.protocol !== "codex") throw Error("不能更改内置连接的协议");
    if (v.protocol !== "codex") serviceUrl(v.baseUrl, "");
    const now = new Date().toISOString(), connectionId = id || randomUUID();
    if (v.apiKey !== undefined) await this.vault.set(connectionId, v.apiKey.trim());
    const { apiKey: _, ...fields } = v;
    const c: AIConnection = { ...fields, id: connectionId, createdAt: old?.createdAt || now, updatedAt: now };
    if (c.protocol === "codex") this.codex.useExecutable(c.codexPath || undefined);
    this.store.put("aiConnection", c); this.notify(); return this.connection(c.id);
  }
  removeConnection(id: string) { if (id === "codex") throw Error("内置连接可以关闭，但不能删除"); this.store.remove("aiConnection", id); this.vault.remove(id); const p = this.preferences(); if (p.defaultConnectionId === id) this.savePreferences({ ...p, defaultConnectionId: "codex" }); this.notify(); }
  async models(id?: string): Promise<AIModel[]> {
    const list = id ? [this.connection(id)] : this.connections().filter(c => c.enabled);
    const failures: Error[] = [];
    const result = await Promise.all(list.map(async c => {
      let models = c.models;
      if (c.protocol === "codex") {
        try { models = await this.codex.models(); }
        catch (e) {
          const error = e instanceof Error ? e : Error("无法读取 Codex 模型列表");
          failures.push(error);
          const current = this.connection(c.id);
          if (current.status !== "error" || current.error !== error.message) {
            this.store.put("aiConnection", { ...current, status: "error", error: redact(error.message) }); this.notify();
          }
          if (id) throw error;
          models = [];
        }
      }
      return models.map(m => ({ ...m, isDefault: c.defaultModel ? m.model === c.defaultModel : m.isDefault, connectionId: c.id, connectionName: c.name, capabilities: m.capabilities || { vision: m.inputModalities?.includes("image") ?? "unknown", tools: c.protocol === "codex" ? true : "unknown", reasoning: m.supportedReasoningEfforts.length > 0 }, favorite: this.preferences().favorites.includes(modelKey(c.id, m.model)) }));
    }));
    const models = result.flat().map(m => {
      const policy = this.modelPolicy(m.connectionId, m.model);
      const capacity = { ...(m.contextWindow ? { contextTokens: m.contextWindow, source: "user" as const } : {}), ...m.capacity, ...policy.capacity };
      return { ...m, execution: policy.execution, capacity, contextWindow: capacity.contextTokens || capacity.inputTokens };
    });
    if (!models.length && failures.length) throw failures[0];
    return models;
  }
  async check(id: string, testModel?: string, rediscover = false, signal = new AbortController().signal) {
    const c = this.connection(id);
    const started = Date.now();
    try {
      if (c.protocol === "codex") {
        if (rediscover) this.codex.rediscover();
        const status = await this.codex.status(signal);
        const models = status.authenticated ? await this.codex.models(signal) : [];
        let limits: unknown, limitMessage: string | undefined;
        try { limits = await this.codex.rateLimits(signal); } catch { limitMessage = "当前 CLI 未返回订阅额度，额度信息暂不可用"; }
        this.store.put("aiConnection", { ...c, checkedAt: new Date().toISOString(), status: status.authenticated ? "ready" : "unconfigured", error: undefined }); this.notify();
        return { id, ...status, models, limits, limitMessage };
      }
      const key = await this.vault.get(id);
      if (testModel) {
        const start = Date.now();
        const r = await invokeProvider(c, key, { model: testModel, system: "Reply briefly.", messages: [{ role: "user", text: "Reply OK." }], signal: operationSignal(signal, this.applicationPolicy().connectionTimeoutMs), policy: this.modelPolicy(id, testModel).execution, capacity: this.modelPolicy(id, testModel).capacity || c.models.find(m => m.model === testModel)?.capacity });
        if (!r.text.trim()) throw Error("连接返回了空回答");
        this.usage({ connectionId: id, model: testModel, taskKind: "test", durationMs: Date.now() - start, state: "completed", ...r.usage });
      } else {
        const found = await discoverModels(c, key, operationSignal(signal, this.applicationPolicy().connectionTimeoutMs));
        c.models = [...found.map(m => ({ ...(c.models.find(x => x.model === m.id) || { model: m.id, displayName: m.name, isDefault: false, defaultReasoningEffort: "", supportedReasoningEfforts: [], capabilities: { vision: "unknown" as const, tools: "unknown" as const, reasoning: "unknown" as const } }), ...(m.capacity ? { capacity: m.capacity } : {}) })), ...c.models.filter(m => m.custom && !found.some((f: { id: string }) => f.id === m.model))];
      }
      this.store.put("aiConnection", { ...c, checkedAt: new Date().toISOString(), status: "ready", error: undefined }); this.notify();
      return { id, authenticated: true, models: c.models };
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : "连接失败");
      if (testModel && c.protocol !== "codex") this.usage({ connectionId: id, model: testModel, taskKind: "test", durationMs: Date.now() - started, state: "failed", error: message });
      this.store.put("aiConnection", { ...c, checkedAt: new Date().toISOString(), status: "error", error: message }); this.notify();
      if (c.protocol === "codex") throw new CodexConnectionError(message, error instanceof CodexConnectionError ? error.diagnostics : { ...this.codex.diagnostics, failureStage: this.codex.diagnostics.failureStage || "connection" });
      throw Error(message);
    }
  }
  async resolve(settings: AISettings, requireVision = false) {
    const c = this.connection(settings.connectionId || this.preferences().defaultConnectionId);
    if (!c.enabled) throw Error("所选连接已关闭");
    const models = await this.models(c.id);
    const model = settings.model ? models.find(m => m.model === settings.model) : models.find(m => m.model === c.defaultModel) || models.find(m => m.isDefault) || models[0];
    if (!model) throw Error("此连接没有可用模型，请在 AI 连接中心获取模型或填写模型 ID");
    if (requireVision && model.capabilities?.vision !== true) throw Error("所选模型尚未确认支持图像。请选择图像模型，或明确改为仅文本问答。");
    const effort = settings.reasoningEffort || defaultEffort(model);
    if (effort && !modelEfforts(model).includes(effort)) throw Error("所选模型不支持此思考强度");
    return { connection: c, model, settings: { ...settings, connectionId: c.id, model: model.model, reasoningEffort: effort || undefined, execution: model.execution, capacity: model.capacity } };
  }
  assistants() { return this.store.all<AssistantProfile>("aiAssistant"); }
  assistant(id = "explain") { const a = this.store.get<AssistantProfile>("aiAssistant", id); if (!a) throw Error("助手不存在"); return structuredClone(a); }
  saveAssistant(id: string | undefined, input: unknown) { const a = assistantSchema.parse(input), existing = id && this.store.get<AssistantProfile>("aiAssistant", id); const result = this.store.put("aiAssistant", { ...a, id: id || randomUUID(), builtin: existing ? existing.builtin : undefined, updatedAt: new Date().toISOString() }); this.notify(); return result; }
  preferences(): AIUserPreferences { return this.store.get("aiPreference", "preferences") || { id: "preferences", defaultConnectionId: "codex", favorites: [], recent: [], names: {}, profiles: { quick: {}, deep: {}, batch: {} } }; }
  savePreferences(input: unknown) { const v = z.object({ defaultConnectionId: z.string(), favorites: z.array(z.string()), recent: z.array(z.string()), names: z.record(z.string(), z.string()), profiles: z.object({ quick: settingsSchema, deep: settingsSchema, batch: settingsSchema }) }).parse(input); this.connection(v.defaultConnectionId); const result = this.store.put("aiPreference", { ...v, id: "preferences" as const }); this.notify(); return result; }
  memories(courseId?: string) { return this.store.all<AIMemory>("aiMemory").filter(m => !m.courseId || m.courseId === courseId); }
  saveMemory(id: string | undefined, input: unknown) { const v = z.object({ courseId: z.string().uuid().optional(), kind: z.enum(["preference", "glossary", "goal"]), title: z.string().min(1), text: z.string() }).parse(input); const result = this.store.put("aiMemory", { ...v, id: id || randomUUID(), updatedAt: new Date().toISOString() }); this.notify(); return result; }
  usage(value: Omit<AIUsage, "id" | "createdAt">) { this.store.put("aiUsage", { ...value, id: randomUUID(), createdAt: new Date().toISOString() }); }
}
