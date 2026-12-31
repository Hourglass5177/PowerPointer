import { createHash } from "node:crypto";
import type { AISettings, Course, KnowledgeReadSession, KnowledgeRevision, ReadingSeed, Turn } from "../shared/types.ts";
import type { Store } from "./store.ts";
import type { KnowledgeEngineFactory } from "./knowledge-runtime.ts";
import { checkpoint, createReadingSession, sameSources } from "./knowledge-sessions.ts";
import { LEARNING_CONTEXT_VERSION, learningHistory, learningSeed } from "./learning-background.ts";
import { guideTeaching, type GuideSnapshot } from "../shared/guide.ts";

export function inheritedGuide(store: Store, seed?: ReadingSeed): GuideSnapshot | undefined {
  const seen = new Set<string>();
  while (seed && !seen.has(seed.sessionId)) {
    seen.add(seed.sessionId);
    const node: KnowledgeReadSession | undefined = store.get("knowledgeSession", seed.sessionId);
    if (!node) return;
    if (node.guide) return structuredClone(node.guide);
    seed = node.parent;
  }
}

export interface ContextHead { id: string; sessionId: string; courseId: string; documentId?: string }
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** New conversations always have a parent, including an explicitly empty course root. */
export function courseRoot(store: Store, courseId: string | undefined, documentId: string): ReadingSeed {
  const course = courseId ? store.get<Course>("course", courseId) : undefined;
  const ids = course?.selectedDocumentIds || [documentId];
  if (!ids.includes(documentId)) throw Error("请先勾选这份课件");
  const guide = course?.knowledgeRevisionId ? store.get<KnowledgeRevision>("knowledge", course.knowledgeRevisionId) : undefined;
  if (guide?.kind === "guide" && guide.state === "completed" && guide.checkpoint && sameSources(ids, guide.documentIds)) return learningSeed(guide.checkpoint);
  const key = `empty:${hash([courseId || "", [...ids].sort()])}`;
  const head = store.get<ContextHead>("learningContextHead", key);
  const existing = head && store.get<KnowledgeReadSession>("knowledgeSession", head.sessionId);
  if (existing?.checkpoint) return structuredClone(existing.checkpoint);
  const root = createReadingSession(store, courseId || "", ids, {}, `${course?.name || "课件"} · 课程背景`, ids.reduce((n, id) => n + (store.document(id)?.pages || 0), 0));
  root.level = "course"; root.cacheKey = key; root.rootSessionId = root.id;
  root.checkpoint = checkpoint(root, "context", 0);
  store.put("knowledgeSession", root); store.put<ContextHead>("learningContextHead", { id: key, sessionId: root.id, courseId: courseId || "" });
  return structuredClone(root.checkpoint);
}

export function ancestor(store: Store, seed: ReadingSeed | undefined, level: KnowledgeReadSession["level"]): KnowledgeReadSession | undefined {
  const seen = new Set<string>();
  while (seed && !seen.has(seed.sessionId)) {
    seen.add(seed.sessionId);
    const node: KnowledgeReadSession | undefined = store.get("knowledgeSession", seed.sessionId);
    if (!node) return;
    if (node.level === level) return node;
    seed = node.parent;
  }
}

/** Only the finished learning results belong in a conversation recap. */
export function guidanceRecap(store: Store, seed?: ReadingSeed) {
  const parts: string[] = [];
  const goal = inheritedGuide(store, seed);
  if (goal) parts.push(`${guideTeaching(goal.preset, goal.learnerRequest)}\n生成此背景时的资料备注：${JSON.stringify(goal.materials.map(m => ({ documentId: m.documentId, note: m.note })))}`);
  parts.push(...learningHistory(store, seed).filter(h => h.background).map(h => h.answer));
  return parts.join("\n\n");
}

/** Immutable snapshot of the completed prefix. This is shared by nested windows and branches. */
export function discussionCheckpoint(store: Store, input: { id: string; title: string; courseId?: string; documentId: string; readingSeed?: ReadingSeed; threadId?: string; contextVersion?: string }, turns: Turn[], level: "conversation" | "reading", throughId?: string, purpose: "full" | "explanation" = "full"): ReadingSeed | undefined {
  const boundary = throughId ? turns.findIndex(t => t.id === throughId) : turns.length - 1;
  if (throughId && boundary < 0) throw Error("分支起点不存在");
  const prefix = turns.slice(0, boundary + 1).filter(t => t.state === "completed" && !(input.readingSeed?.level && ["conversation", "reading"].includes(input.readingSeed.level) && t.originTurnId && !t.requestId));
  const last = prefix.at(-1);
  if (!last) return structuredClone(input.readingSeed);
  const boundaryId = hash([level, input.id, last.id, input.readingSeed?.sessionId, input.readingSeed?.through]);
  // A lightweight window must never replace the evidence for a regular branch.
  const key = purpose === "explanation" ? `explanation:${boundaryId}:${hash(prefix.map(t => [t.id, t.question, t.answer]))}` : `boundary:${boundaryId}`;
  const found = store.db.prepare("SELECT json_extract(body,'$.checkpoint') AS seed FROM records WHERE kind='knowledgeSession' AND json_extract(body,'$.cacheKey')=? LIMIT 1").get(key);
  if (typeof found?.seed === "string") return JSON.parse(found.seed) as ReadingSeed;
  const settings = { model: last.model, connectionId: last.connectionId || "codex" };
  const node = createReadingSession(store, input.courseId || "", input.readingSeed?.documentIds || last.snapshot.documentIds || [input.documentId], settings, input.title, input.readingSeed?.total || 0, input.documentId, input.readingSeed);
  node.level = level; node.ownerId = input.id; node.cacheKey = key;
  node.turns = prefix.map(t => ({ id: t.id, key: t.id, prompt: purpose === "explanation" ? t.question : `${t.question}\n选区：${t.snapshot.guideQuote || t.snapshot.selectedText || ""}`, answer: t.answer, images: [...t.snapshot.images], sources: [...t.snapshot.sources, ...(t.toolSources || [])], pages: [], runtimeTurnId: t.threadTurnId, state: "completed" }));
  node.threadId = last.runtimeThreadId || input.threadId;
  node.checkpoint = { ...checkpoint(node, node.threadId && last.threadTurnId ? "fork" : "context", input.readingSeed?.completed || 0), contextVersion: last.contextVersion || input.contextVersion };
  store.put("knowledgeSession", node);
  return structuredClone(node.checkpoint);
}

export class LearningContexts {
  constructor(private store: Store, _factory: KnowledgeEngineFactory, private notify: () => void) {}
  async ensureDocument(parent: ReadingSeed, documentId: string, settings: AISettings, signal: AbortSignal): Promise<ReadingSeed> {
    signal.throwIfAborted();
    if (parent.level !== "course") return parent;
    if (!parent.documentIds.includes(documentId)) throw Error("课件不在这个课程背景中");
    const root = this.store.get<KnowledgeReadSession>("knowledgeSession", parent.sessionId);
    if (!root) throw Error("课程背景已删除");
    const promoted = this.store.get<ContextHead>("learningContextHead", `promoted:${parent.sessionId}:${documentId}`);
    const promotedNode = promoted && this.store.get<KnowledgeReadSession>("knowledgeSession", promoted.sessionId);
    if (promotedNode?.checkpoint) return learningSeed(promotedNode.checkpoint);
    const key = `document:${LEARNING_CONTEXT_VERSION}:${hash([parent.sessionId, parent.through, documentId])}`;
    const head = this.store.get<ContextHead>("learningContextHead", key);
    const existing = head && this.store.get<KnowledgeReadSession>("knowledgeSession", head.sessionId);
    if (existing?.checkpoint) return learningSeed(existing.checkpoint);
    const doc = this.store.document(documentId); if (!doc) throw Error("课件已删除");
    const node = createReadingSession(this.store, root.courseId, parent.documentIds, settings, `${doc.name} · 资料背景`, doc.pages, documentId, learningSeed(parent));
    node.level = "document"; node.cacheKey = key; node.rootSessionId = parent.sessionId;
    node.guide = root.guide && structuredClone(root.guide);
    const worker = (root.workerSessionIds || []).map(id => this.store.get<KnowledgeReadSession>("knowledgeSession", id)).find(s => s?.documentId === documentId);
    const evidence = worker && this.store.all<{ sessionId: string; answer: string; sources: import("../shared/types.ts").Source[] }>("guideEvidenceCache").find(e => e.sessionId === worker.id);
    const material = root.guide?.materials.find(m => m.documentId === documentId);
    const answer = evidence?.answer || `《${doc.name}》共 ${doc.pages} 页。${material?.note ? `资料备注：${material.note}。` : ""}尚无独立资料摘要，按当前问题需要读取正文，不预先通读整份资料。`;
    node.workerSessionIds = worker ? [worker.id] : [];
    node.turns = [{ id: hash([node.id, "background"]), key: "guide", prompt: "使用现有资料摘要或目录，按需深入阅读。", answer, sources: evidence?.sources || [], images: [], pages: [], state: "completed" }];
    node.checkpoint = learningSeed(checkpoint(node, "context", 0));
    this.store.put("knowledgeSession", node);
    this.store.put<ContextHead>("learningContextHead", { id: key, sessionId: node.id, courseId: root.courseId, documentId });
    // Prepare the source-free packet now; first questions never run a document-analysis task.
    learningHistory(this.store, node.checkpoint);
    this.notify(); return structuredClone(node.checkpoint);
  }
  promote(seed: ReadingSeed, documentId: string, text: string, sources: import("../shared/types.ts").Source[]) {
    const document = ancestor(this.store, seed, "document");
    if (!document?.checkpoint) throw Error("当前讨论没有可更新的课件背景");
    const course = ancestor(this.store, document.parent, "course");
    if (!course?.checkpoint) throw Error("课程背景不存在");
    const current = this.store.get<ContextHead>("learningContextHead", `promoted:${course.id}:${documentId}`);
    const previous = current && this.store.get<KnowledgeReadSession>("knowledgeSession", current.sessionId);
    const parent = previous?.checkpoint || document.checkpoint;
    const node = createReadingSession(this.store, document.courseId, parent.documentIds, document.settings, document.title, document.total, documentId, parent);
    node.level = "document"; node.rootSessionId = course.id;
    node.turns = [{ id: hash([node.id, text]), key: "guide", prompt: "用户主动归纳到共享背景的结论（用户笔记，需与课件原文区分）", answer: text, sources, images: [], pages: [], state: "completed" }];
    node.checkpoint = checkpoint(node, "context", parent.completed);
    this.store.put("knowledgeSession", node);
    this.store.put<ContextHead>("learningContextHead", { id: `promoted:${course.id}:${documentId}`, sessionId: node.id, courseId: document.courseId, documentId });
    this.notify(); return node.checkpoint;
  }
  close() {}
}
