import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { Store } from "../server/store.ts";
import { CourseService } from "../server/courses.ts";
import { GlobalGuideReader } from "../server/global-guide.ts";
import { documentEvidence, evidencePacket, evidenceBatches } from "../server/guidance-evidence.ts";
import { checkpoint, readingHistory } from "../server/knowledge-sessions.ts";
import { LearningContexts, courseRoot, discussionCheckpoint } from "../server/learning-nodes.ts";
import { ReadingService } from "../server/reading.ts";
import { Lifecycle } from "../server/lifecycle.ts";
import { captureKnowledge } from "../server/learning-context.ts";
import { portableContext } from "../server/portable-context.ts";
import { AIRuntime } from "../server/ai-runtime.ts";
import type { AIConfig } from "../server/ai-config.ts";
import type { KnowledgeEngine, ReadInput } from "../server/knowledge-runtime.ts";
import type { ImportManager } from "../server/imports.ts";
import type { Codex } from "../server/codex.ts";
import type { Conversation, Document, KnowledgeReadSession, KnowledgeReadTurn, KnowledgeRevision, Turn } from "../shared/types.ts";

function fixture(counts = [2, 2], capacity = 128000) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "global-guide-"));
  const store = new Store(dir); mkdirSync(path.join(dir, "attachments"));
  const docs = counts.map((pages, i) => ({ id: String.fromCharCode(97 + i).repeat(64), name: `Lecture ${i + 1}.pdf`, pages, indexedPages: pages, indexStatus: "ready", page: 1, rotation: 0, zoom: 1, createdAt: new Date().toISOString() } as Document));
  for (const d of docs) { store.put("document", d); for (let p = 1; p <= d.pages; p++) store.page(d.id, p, `文档${d.name} 第${p}页：函数、递归与类型。`.repeat(5)); }
  const courses = new CourseService(store, {} as ImportManager, () => {}), course = courses.create("函数式编程", docs.map(d => d.id));
  const calls: { sid: string; input: ReadInput }[] = [];
  let before: (s: KnowledgeReadSession, input: ReadInput) => Promise<void> | void = () => {};
  let after: (s: KnowledgeReadSession, input: ReadInput) => void = () => {};
  const factory = (): KnowledgeEngine => ({
    capacity: async () => capacity, outline: async () => "", close: async () => {},
    read: async (sid, input, signal) => {
      signal.throwIfAborted(); const s = store.get<KnowledgeReadSession>("knowledgeSession", sid)!;
      const done = s.turns.find(t => t.key === input.key && t.state === "completed"); if (done) return done;
      calls.push({ sid, input: structuredClone(input) }); await before(s, input); signal.throwIfAborted();
      const cited = [...new Map((input.sources || s.turns.flatMap(t => t.sources)).map(source => [source.documentId, source])).values()];
      const turn: KnowledgeReadTurn = { id: randomUUID(), key: input.key, prompt: input.prompt, answer: `${input.key}: ${cited.map(s => `[第${s.page}页](source:${s.id})`).join(" ")}`, sources: input.sources || [], images: [], pages: [], state: "completed", runtimeTurnId: randomUUID() };
      s.turns.push(turn); s.threadId ||= `thread-${sid}`; s.checkpoint = checkpoint(s, "fork"); store.put("knowledgeSession", s); after(s, input); return turn;
    },
  });
  const revision = () => store.put<KnowledgeRevision>("knowledge", { id: randomUUID(), kind: "guide", courseId: course.id, documentIds: docs.map(d => d.id), courseDocumentIds: docs.map(d => d.id), settings: { connectionId: "codex", model: "test" }, state: "building", pages: [], chapters: [], summary: "", total: counts.reduce((a, b) => a + b), createdAt: new Date().toISOString() });
  const reader = new GlobalGuideReader(store, factory, r => store.put("knowledge", r));
  const contexts = new LearningContexts(store, factory, () => {});
  const turn = (conversationId: string, answer: string, extra: Partial<Turn> = {}): Turn => ({ id: randomUUID(), conversationId, question: `问题 ${answer}`, answer, createdAt: new Date().toISOString(), state: "completed", connectionId: "codex", model: "test", runtimeThreadId: "discussion-thread", threadTurnId: randomUUID(), snapshot: { conversationId, selectedText: "", documentId: docs[0].id, documentIds: docs.map(d => d.id), courseId: course.id, page: 1, rotation: 0, scope: "page", textOnly: true, sources: [], images: [], extraPages: [] }, ...extra });
  return { dir, store, docs, course, courses, factory, calls, reader, contexts, revision, turn, before(fn: typeof before) { before = fn; }, after(fn: typeof after) { after = fn; }, close() { contexts.close(); courses.close(); store.close(); assert.ok(path.resolve(dir).startsWith(path.join(os.tmpdir(), "global-guide-"))); rmSync(dir, { recursive: true, force: true }); } };
}

test("完整重复文本合并并保留全部页码，扫描页与长页面不遗漏", () => {
  const f = fixture();
  try {
    f.store.page(f.docs[1].id, 1, f.store.pages(f.docs[0].id)[0].text);
    f.store.page(f.docs[0].id, 2, ""); f.store.page(f.docs[1].id, 2, "");
    const sources = documentEvidence(f.store, f.docs.map(d => d.id));
    const packet = JSON.parse(evidencePacket(sources));
    assert.equal(packet.content.length, 3); assert.equal(packet.content[0].locations.length, 2);
    assert.equal(sources.filter(s => s.image).length, 2);
    const long = { ...sources[0], text: "完整正文".repeat(7000) };
    const batches = evidenceBatches([long, ...sources.slice(1)], 4500, 1);
    assert.equal(batches.flat().filter(s => s.id === long.id).map(s => s.text).join(""), long.text);
    assert.equal(batches.flat().filter(s => s.image).length, 2);
    assert.ok(batches.every(b => b.filter(s => s.image).length <= 1));
  } finally { f.close(); }
});

test("7份588页全部纳入单会话分析，综合前不会发布第一份的结果", async () => {
  const f = fixture([90, 90, 102, 76, 78, 88, 64], 24000);
  try {
    const r = f.revision();
    f.before((s, input) => {
      assert.equal(f.store.get<KnowledgeRevision>("knowledge", r.id)?.summary, "");
      if (input.key === "guide") assert.equal(new Set(s.turns.flatMap(t => t.sources.map(s => s.documentId))).size, 7);
    });
    await f.reader.run(r.id, new AbortController().signal);
    const result = f.store.get<KnowledgeRevision>("knowledge", r.id)!;
    assert.equal(result.state, "completed"); assert.equal(result.analyzedDocumentIds?.length, 7);
    assert.equal(result.checkpoint?.completed, 588); assert.equal(result.pages.length, 0);
    assert.equal(new Set(f.calls.map(c => c.sid)).size, 1); assert.ok(f.calls.length < 30);
    assert.equal(new Set(f.calls.flatMap(c => c.input.sources?.map(s => s.id) || [])).size, 588);
    assert.ok(f.calls.slice(0, -1).every(c => !c.input.webSearch)); assert.equal(f.calls.at(-1)?.input.webSearch, true);
    assert.equal(courseRoot(f.store, f.course.id, f.docs[0].id).sessionId, result.courseSessionId);
  } finally { f.close(); }
});

test("暂停恢复复用已完成证据；来源变化保留旧结果但不能成为新根", async () => {
  const f = fixture([8, 8], 16000), controller = new AbortController();
  try {
    for (const d of f.docs) for (let p = 1; p <= d.pages; p++) f.store.page(d.id, p, "");
    const r = f.revision(); r.settings.execution = { batchImages: 4 }; f.store.put("knowledge", r);
    f.after(() => controller.abort()); await f.reader.run(r.id, controller.signal);
    assert.equal(f.store.get<KnowledgeRevision>("knowledge", r.id)?.state, "paused");
    assert.notEqual(courseRoot(f.store, f.course.id, f.docs[0].id).sessionId, f.calls[0].sid);
    f.after(() => {}); f.courses.save({ ...f.courses.get(f.course.id), selectedDocumentIds: [f.docs[0].id] });
    await f.reader.run(r.id, new AbortController().signal);
    assert.equal(f.calls.filter(c => c.input.key === "evidence:0").length, 1);
    assert.equal(f.store.get<KnowledgeRevision>("knowledge", r.id)?.state, "completed");
    assert.notEqual(courseRoot(f.store, f.course.id, f.docs[0].id).sessionId, f.calls[0].sid);
  } finally { f.close(); }
});

test("模型实际容量不足时拆分并保存计划，恢复不重复发送大请求", async () => {
  const f = fixture([4]), controller = new AbortController();
  try {
    f.before((_s, input) => { if ((input.sources?.length || 0) > 2) throw Error("context length exceeded"); });
    f.after((_s, input) => { if (input.key === "guide:a") controller.abort(); });
    const r = f.revision(); await f.reader.run(r.id, controller.signal);
    assert.equal(f.store.get<KnowledgeRevision>("knowledge", r.id)?.state, "paused");
    f.after(() => {}); await f.reader.run(r.id, new AbortController().signal);
    assert.equal(f.store.get<KnowledgeRevision>("knowledge", r.id)?.state, "completed");
    assert.equal(f.calls.filter(c => (c.input.sources?.length || 0) > 2).length, 1);
    assert.equal(f.calls.filter(c => c.input.key === "guide:a").length, 1);
  } finally { f.close(); }
});

test("最终导读遗漏文件时不能发布，修订使用完整证据并可继续重试", async () => {
  const f = fixture([3, 3], 16000);
  try {
    let omit = true;
    f.after((s, input) => {
      if (omit && input.key.startsWith("guide")) {
        s.turns.at(-1)!.answer = `[仅第一份](source:knowledge-${f.docs[0].id.slice(0, 12)}-p1)`;
        f.store.put("knowledgeSession", s);
      }
    });
    const r = f.revision(); await f.reader.run(r.id, new AbortController().signal);
    assert.equal(f.store.get<KnowledgeRevision>("knowledge", r.id)?.state, "failed");
    assert.equal(f.store.get<KnowledgeRevision>("knowledge", r.id)?.summary, "");
    assert.notEqual(courseRoot(f.store, f.course.id, f.docs[0].id).sessionId, f.calls[0].sid);
    omit = false; await f.reader.run(r.id, new AbortController().signal);
    assert.equal(f.store.get<KnowledgeRevision>("knowledge", r.id)?.state, "completed");
    assert.ok(f.calls.some(c => c.input.key === "guide:coverage:2"));
    assert.ok(f.calls.at(-1)?.input.prompt.includes("完整的各批证据摘要"));
  } finally { f.close(); }
});

test("并发首问复用资料目录，不调用模型通读课件，已取消请求不创建背景", async () => {
  const f = fixture([2]);
  try {
    const root = courseRoot(f.store, f.course.id, f.docs[0].id);
    const cancelled = new AbortController(); cancelled.abort();
    await assert.rejects(f.contexts.ensureDocument(root, f.docs[0].id, { model: "test" }, cancelled.signal));
    f.before(() => { throw Error("首问不应调用资料分析模型"); });
    const [a, b] = await Promise.all([1, 2].map(() => f.contexts.ensureDocument(root, f.docs[0].id, { model: "test" }, new AbortController().signal)));
    assert.deepEqual(a, b); assert.equal(f.calls.length, 0);
    const again = await f.contexts.ensureDocument(root, f.docs[0].id, { model: "test" }, new AbortController().signal);
    assert.deepEqual(again, a); assert.equal(f.calls.length, 0);
    assert.equal(f.store.get<KnowledgeReadSession>("knowledgeSession", a.sessionId)?.parent?.sessionId, root.sessionId);
    assert.ok(f.calls.every(c => !c.input.prompt.includes("学生的秘密问题")));
    f.before(() => {});
    const r = f.revision(); await f.reader.run(r.id, new AbortController().signal);
    const newer = await f.contexts.ensureDocument(courseRoot(f.store, f.course.id, f.docs[0].id), f.docs[0].id, { model: "test" }, new AbortController().signal);
    assert.notEqual(newer.sessionId, a.sessionId); assert.equal(a.level, "document");
  } finally { f.close(); }
});

test("当前选区继承最近回答；从指定回答派生及多层子窗只继承固定前缀", async () => {
  const f = fixture([2]);
  try {
    const root = courseRoot(f.store, f.course.id, f.docs[0].id);
    const seed = await f.contexts.ensureDocument(root, f.docs[0].id, { model: "test" }, new AbortController().signal);
    const c = f.store.put<Conversation>("conversation", { id: randomUUID(), title: "对话 A", courseId: f.course.id, documentId: f.docs[0].id, createdAt: new Date().toISOString(), readingSeed: seed });
    const first = f.turn(c.id, "先前讨论"), future = f.turn(c.id, "之后讨论"); f.store.put("turn", first); f.store.put("turn", future);
    const reading = new ReadingService(f.store, async () => {}, () => {}, () => {}, () => {}, (courseId, doc) => courseRoot(f.store, courseId, doc));
    const input = { id: randomUUID(), conversationId: c.id, selection: { id: randomUUID(), kind: "text" as const, documentId: f.docs[0].id, page: 1, rotation: 0, text: "选区" }, settings: {}, layout: { x: 0, y: 0, width: 400, height: 400, minimized: false } };
    const current = reading.create(input);
    assert.equal(readingHistory(f.store, current.readingSeed).at(-1)?.answer, "之后讨论");
    const fixed = reading.create({ ...input, id: randomUUID(), selection: { ...input.selection, kind: "answer", turnId: first.id } });
    assert.equal(fixed.readingSeed?.turnId, first.threadTurnId);
    assert.ok(readingHistory(f.store, fixed.readingSeed).every(t => t.answer !== "之后讨论"));
    const nestedFirst = f.turn(c.id, "子窗回答", { readingSessionId: fixed.id }), nestedFuture = f.turn(c.id, "子窗未来回答", { readingSessionId: fixed.id });
    f.store.put("readingTurn", nestedFirst); f.store.put("readingTurn", nestedFuture);
    const child = reading.create({ ...input, id: randomUUID(), parentId: fixed.id, selection: { ...input.selection, kind: "answer", turnId: nestedFirst.id } });
    const history = readingHistory(f.store, child.readingSeed);
    assert.equal(history.at(-1)?.answer, "子窗回答"); assert.ok(history.every(t => !t.answer.includes("未来") && t.answer !== "之后讨论"));
    assert.equal(f.store.get<KnowledgeReadSession>("knowledgeSession", child.readingSeed!.sessionId)?.parent?.sessionId, fixed.readingSeed?.sessionId);
    assert.equal(f.store.conversation(c.id)?.readingSeed?.sessionId, seed.sessionId);
  } finally { f.close(); }
});

test("手动归纳只供新对话继承，旧祖先线程与附件在原会话删除后仍保留", async () => {
  const f = fixture([2]);
  try {
    const root = courseRoot(f.store, f.course.id, f.docs[0].id);
    const seed = await f.contexts.ensureDocument(root, f.docs[0].id, { model: "test" }, new AbortController().signal);
    const c = { id: randomUUID(), title: "讨论", documentId: f.docs[0].id, courseId: f.course.id, readingSeed: seed };
    const own = f.turn(c.id, "私人讨论");
    const image = `${randomUUID()}-0.png`; writeFileSync(path.join(f.dir, "attachments", image), "image"); own.snapshot.images = [image];
    const fixed = discussionCheckpoint(f.store, c, [own], "conversation")!;
    const promoted = f.contexts.promote(fixed, f.docs[0].id, "可共享结论", []);
    const next = await f.contexts.ensureDocument(root, f.docs[0].id, { model: "test" }, new AbortController().signal);
    assert.equal(next.sessionId, promoted.sessionId);
    assert.equal(readingHistory(f.store, fixed).at(-1)?.answer, "私人讨论");
    assert.equal(readingHistory(f.store, next).at(-1)?.answer, "可共享结论");
    assert.ok(readingHistory(f.store, next).every(t => t.answer !== "私人讨论"));
    const knowledge = captureKnowledge(f.store, f.course.id, [f.docs[0].id]);
    assert.match(knowledge.chapters[0].summary, /尚无独立资料摘要/); assert.match(knowledge.chapters[0].summary, /可共享结论/);
    f.store.put("conversation", { ...c, id: randomUUID(), readingSeed: fixed });
    f.store.put("ownedThread", { id: fixed.threadId!, ownerId: c.id });
    const lifecycle = new Lifecycle(f.store, {} as Codex, () => {}, () => {}); lifecycle.collect();
    assert.ok(existsSync(path.join(f.dir, "attachments", image))); assert.equal(lifecycle.pendingCleanup().length, 0);
    assert.throws(() => readingHistory(f.store, { ...fixed, sessionId: "missing" }), /不完整/);
  } finally { f.close(); }
});

test("跨连接恢复完整父链证据与附件；容量估算不截断历史", async t => {
  const f = fixture([2]);
  try {
    const seed = await f.contexts.ensureDocument(courseRoot(f.store, f.course.id, f.docs[0].id), f.docs[0].id, { model: "test" }, new AbortController().signal);
    const c = { id: randomUUID(), title: "父讨论", documentId: f.docs[0].id, readingSeed: seed };
    const first = f.turn(c.id, "视觉结论"), future = f.turn(c.id, "不能继承的未来回答");
    const cited = documentEvidence(f.store, [f.docs[0].id])[0];
    first.snapshot.sources = [cited]; first.answer += ` [课件第1页](source:${cited.id})`;
    first.snapshot.images = [`${randomUUID()}-0.png`]; first.question = "原始长问题".repeat(6000);
    const fixed = discussionCheckpoint(f.store, c, [first, future], "conversation", first.id)!;
    let capacity = 128000;
    const config = { store: f.store, resolve: async (settings: object) => ({ settings, connection: { id: "another", protocol: "openai" }, model: { model: "other", contextWindow: capacity } }) } as unknown as AIConfig;
    const restored = await portableContext(config, { model: "other", connectionId: "another" }, fixed, [], 1000, new AbortController().signal);
    assert.ok(restored.some(m => m.text.includes("视觉结论"))); assert.ok(restored.every(m => !m.text.includes("不能继承")));
    assert.ok(restored.some(m => m.images?.some(image => image.endsWith(first.snapshot.images[0]))));
    assert.ok(restored.some(m => m.text.includes("knowledge-")));
    capacity = 8000;
    t.mock.method(AIRuntime.prototype, "worker", () => ({ thread: async () => "compact", run: async () => ({ text: "已压缩的视觉结论及来源", status: "completed", turnId: "compact-turn" }), shutdown: async () => {} }));
    const compressed = await portableContext(config, { model: "other", connectionId: "another" }, fixed, [], 1000, new AbortController().signal);
    assert.deepEqual(compressed, restored);
    assert.equal(f.store.all<any>("portableContext").length, 0);
    assert.equal(readingHistory(f.store, fixed).at(-1)?.prompt.startsWith(first.question), true);
  } finally { f.close(); }
});
