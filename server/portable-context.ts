import path from "node:path";
import type { AISettings, ReadingSeed, Turn, TurnProgress } from "../shared/types.ts";
import type { AIConfig } from "./ai-config.ts";
import type { AIOptions } from "./codex.ts";
import { readingHistory } from "./knowledge-sessions.ts";
import { evidencePacket } from "./guidance-evidence.ts";
import { learningHistory, type InheritedRecord } from "./learning-background.ts";
import { citedSources } from "../shared/chat.ts";

type History = NonNullable<AIOptions["portableHistory"]>;
type Progress = Omit<TurnProgress, "updatedAt">;
type Options = { mode?: "discussion" | "generation"; onProgress?: (progress: Progress) => void };
function messages(config: AIConfig, records: InheritedRecord[]): History {
  // Final guides already contain source links; the separate citation lookup stays server-side.
  return records.flatMap(h => [{ role: "user" as const, text: h.prompt + (h.background ? "" : "\n" + evidencePacket(h.sources)), images: h.images.map(f => path.join(config.store.dir, "attachments", f)) }, { role: "assistant" as const, text: h.answer }]);
}

/** Restore final learning results plus the fixed discussion prefix, never generation history. */
export async function portableContext(config: AIConfig, settings: AISettings, seed: ReadingSeed | undefined, turns: Turn[], inputCost: number, signal: AbortSignal, options: Options = {}): Promise<History> {
  signal.throwIfAborted();
  const inherited: InheritedRecord[] = options.mode === "generation" ? readingHistory(config.store, seed) : learningHistory(config.store, seed);
  const own = turns.filter(t => t.state === "completed" && !(t.guideRevisionId && inherited.some(h => h.answer === t.answer)) && !(seed?.level && ["conversation", "reading"].includes(seed.level) && t.originTurnId && !t.requestId));
  const records: InheritedRecord[] = [...inherited, ...own.map(t => ({ prompt: t.question + (t.snapshot.guideQuote ? "\n选区："+t.snapshot.guideQuote : ""), answer: t.answer, sources: citedSources(t.answer, new Map([...t.snapshot.sources, ...(t.toolSources || [])].map(s => [s.id, s]))), images: t.snapshot.images }))];
  if (!records.length) return [];
  options.onProgress?.({ stage: "background", detail: "完整学习背景已载入，按模型实际容量处理" });
  return messages(config, records);
}
