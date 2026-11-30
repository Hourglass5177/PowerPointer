import { createHash } from "node:crypto";
import type { Store } from "./store.ts";
import type { KnowledgeReadSession, KnowledgeRevision, ReadingSeed, Source } from "../shared/types.ts";
import { citedSources } from "../shared/chat.ts";

export const LEARNING_CONTEXT_VERSION = "learning-background-v2-complete";
export interface InheritedRecord {
  prompt: string;
  answer: string;
  sources: Source[];
  images: string[];
  background?: boolean;
}
interface PreparedBackground {
  id: string;
  fingerprint: string;
  record: InheritedRecord;
  createdAt: string;
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const cacheId = (seed: ReadingSeed) => `${LEARNING_CONTEXT_VERSION}:${seed.sessionId}:${seed.through}`;

/** A citation index preserves navigation without resending the pages read during generation. */
function references(text: string, sources: Source[], allowed: string[]) {
  return citedSources(text, new Map(sources.filter(s => allowed.includes(s.documentId) && !s.deleted).map(s => [s.id, s])))
    .map(({ image: _image, coverage: _coverage, ...s }) => ({ ...s, text: "" }));
}
function materialIndex(store: Store, node: KnowledgeReadSession) {
  return node.documentIds.map(id => {
    const doc = store.document(id), material = node.guide?.materials.find(m => m.documentId === id);
    return { id, name: doc?.name || "来源已删除", pages: doc?.pages || 0, purpose: material?.purpose, note: material?.note || "" };
  });
}

/** Run when a guide is finalized/adopted. Only the finished result is inheritable. */
export function prepareGuideBackground(store: Store, revision: KnowledgeRevision) {
  if (revision.kind !== "guide" || revision.state !== "completed" || !revision.checkpoint) return;
  const node = store.get<KnowledgeReadSession>("knowledgeSession", revision.checkpoint.sessionId);
  if (!node) return;
  return prepareCourse(store, revision.checkpoint, node, revision.summary, revision.frameworkSources || []);
}
function prepareCourse(store: Store, seed: ReadingSeed, node: KnowledgeReadSession, summary: string, sources: Source[]) {
  const materials = materialIndex(store, node);
  const record: InheritedRecord = {
    background: true,
    prompt: `以下是已生成的课程总览和可查阅资料目录，不包含生成过程。总览是教学归纳；资料正文与图像只在本轮需要时读取，不能声称已逐页阅读。目录不是已读证据。\n资料目录：${JSON.stringify(materials)}`,
    answer: summary || "尚未生成课程总览。先回答当前页面的问题，必要时按目录查阅资料。",
    sources: references(summary, sources, seed.documentIds), images: [],
  };
  const id = cacheId(seed), fingerprint = hash(record);
  const cached = store.get<PreparedBackground>("learningBackground", id);
  if (cached?.fingerprint === fingerprint) return cached.record;
  store.put<PreparedBackground>("learningBackground", { id, fingerprint, record, createdAt: new Date().toISOString() });
  return record;
}

/** Learning results and actual discussions are separate from the generator's working history. */
export function learningHistory(store: Store, seed?: ReadingSeed, seen = new Set<string>()): InheritedRecord[] {
  if (!seed) return [];
  const node = store.get<KnowledgeReadSession>("knowledgeSession", seed.sessionId);
  if (!node || seed.through > node.turns.length) throw Error("父上下文记录不完整，请恢复原记录后重试");
  if (seen.has(node.id)) throw Error("父上下文链存在循环，无法恢复");
  seen.add(node.id);
  const turns = node.turns.slice(0, seed.through).filter(t => t.state === "completed");
  if (node.level === "course" || !node.documentId && !node.level) {
    const revision = store.all<KnowledgeRevision>("knowledge").find(r => r.kind === "guide" && r.state === "completed" && r.checkpoint?.sessionId === seed.sessionId && r.checkpoint.through === seed.through);
    if (revision) return [prepareCourse(store, seed, node, revision.summary, revision.frameworkSources || [])];
    const final = turns.filter(t => t.key === "guide" || t.key.startsWith("guide:")).at(-1);
    // A revised course replaces its predecessor; do not walk through older generation runs.
    return [prepareCourse(store, seed, node, final?.answer || "", final?.sources || [])];
  }
  const parent = learningHistory(store, node.parent, seen);
  if (node.level === "document" || !node.level) {
    const final = turns.filter(t => t.key === "guide" || t.key.startsWith("guide:")).at(-1);
    const summary = final?.answer || turns.map(t => t.answer).join("\n\n");
    if (!summary || parent.some(h => h.answer === summary)) return parent;
    return [...parent, { background: true, prompt: `当前资料说明：${node.title}。这是已有摘要，需要细节时按需读取原文。`, answer: summary,
      sources: references(summary, final?.sources || turns.flatMap(t => t.sources), seed.documentIds), images: [] }];
  }
  return [...parent, ...turns.map(t => ({ prompt: t.prompt, answer: t.answer, images: t.images,
    sources: citedSources(t.answer, new Map(t.sources.filter(s => seed.documentIds.includes(s.documentId)).map(s => [s.id, s]))) }))];
}

/** A generation thread is never a live conversation's parent thread. */
export function learningSeed(seed: ReadingSeed): ReadingSeed {
  const { threadId: _thread, turnId: _turn, compressed, ...rest } = structuredClone(seed);
  return { ...rest, ...(compressed === undefined ? {} : { compressed }), mode: "context", contextVersion: LEARNING_CONTEXT_VERSION };
}
