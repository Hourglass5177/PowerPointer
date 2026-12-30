import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Store } from "./store.ts";
import { defaultGuidePresets, guideTeaching, guideStages, type GuidePreset } from "../shared/guide.ts";
import { instructions } from "./codex.ts";
export const guidePresetSchema = z.object({
  name: z.string().trim().min(1), description: z.string(), prompt: z.string().trim().min(1), style: z.string(),
  settings: z.object({ connectionId: z.string().optional(), model: z.string().optional(), reasoningEffort: z.string().optional(), webSearch: z.boolean().optional() }),
  depth: z.enum(["targeted", "thorough"]), images: z.enum(["auto", "all", "text"]), parallel: z.number().int().positive().nullable().default(null),
});
export function guidePresets(store: Store): GuidePreset[] {
  const saved = store.all<GuidePreset>("guidePreset");
  return [...defaultGuidePresets.map(p => saved.find(s => s.id === p.id) || p), ...saved.filter(p => !defaultGuidePresets.some(d => d.id === p.id))];
}
export function guidePreset(store: Store, id = "mastery") { const p = guidePresets(store).find(p => p.id === id); if (!p) throw Error("学习预设不存在，请重新选择"); return structuredClone(p); }
export function saveGuidePreset(store: Store, id: string | undefined, value: unknown): GuidePreset {
  if (id) guidePreset(store, id);
  return store.put("guidePreset", { ...guidePresetSchema.parse(value), id: id || randomUUID(), builtin: !!id && defaultGuidePresets.some(p => p.id === id), updatedAt: new Date().toISOString() });
}
export function guideSystem(preset: GuidePreset, learnerRequest = "") { return `${instructions}\n\n${guideTeaching(preset, learnerRequest)}`; }
export function guidePreview(preset: GuidePreset) { return { system: guideSystem(preset), stages: { plan: guideStages.plan, evidence: guideStages.evidence, synthesis: guideStages.synthesis, edit: guideStages.edit, verify: guideStages.verify }, settings: { ...preset.settings, depth: preset.depth, images: preset.images, parallel: preset.parallel }, evidence: "资料正文、来源索引、人工备注随各阶段任务作为独立证据消息提供；它们不会进入系统人格指令。" }; }
