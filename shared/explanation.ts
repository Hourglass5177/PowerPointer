import type { AISettings, SelectionRef } from "./types.ts";
export const explanationSettingsKey = "pointer-explanation-settings-v1";
export function readExplanationSettings(storage: Pick<Storage, "getItem">): AISettings | undefined {
  try {
    const value = JSON.parse(storage.getItem(explanationSettingsKey) || "null");
    if (!value || typeof value !== "object") return;
    const result: Record<string, string | boolean> = {};
    for (const key of ["connectionId", "model", "reasoningEffort", "assistantId"]) if (typeof value[key] === "string" && value[key]) result[key] = value[key];
    for (const key of ["webSearch", "deepThinking", "agentTools", "textOnly"]) if (typeof value[key] === "boolean") result[key] = value[key];
    return Object.keys(result).length ? result : undefined;
  } catch { return; }
}
export function explanationQuestion(selection: Pick<SelectionRef, "text">, prompt = "") {
  const question = selection.text?.trim() ? `请解释“${selection.text}”。` : "请解释这个选框区域。";
  return prompt.trim() ? `${question}\n\n补充要求：${prompt.trim()}` : question;
}
