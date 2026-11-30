import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../server/store.ts";
import { ChatService } from "../server/chat.ts";
import type { Codex } from "../server/codex.ts";
import { createReadingSession, checkpoint } from "../server/knowledge-sessions.ts";
import { learningHistory, prepareGuideBackground } from "../server/learning-background.ts";
import { courseRoot, LearningContexts } from "../server/learning-nodes.ts";
import { portableContext } from "../server/portable-context.ts";
import { AIRuntime } from "../server/ai-runtime.ts";
import type { AIConfig } from "../server/ai-config.ts";
import type { KnowledgeEngineFactory } from "../server/knowledge-runtime.ts";
import type { Course, Document, KnowledgeReadSession, KnowledgeRevision, TurnProgress } from "../shared/types.ts";

function fixture(summary = "已生成的课程介绍 [第1页](source:lesson-p1)") {
  const dir = mkdtempSync(path.join(os.tmpdir(), "learning-background-")), store = new Store(dir);
  const doc: Document = { id: "a".repeat(64), name: "有限自动机.pdf", pages: 9, page: 1, zoom: 1, rotation: 0, indexStatus: "ready", indexedPages: 9, createdAt: new Date().toISOString() };
  store.put("document", doc);
  const course: Course = { id: randomUUID(), name: "计算理论", files: [], changes: [], documentIds: [doc.id], selectedDocumentIds: [doc.id], createdAt: doc.createdAt, updatedAt: doc.createdAt };
  store.put("course", course);
  const source = { id: "lesson-p1", documentId: doc.id, documentName: doc.name, page: 1, text: "不应自动发送的整份原文".repeat(10000), image: true };
  const root = createReadingSession(store, course.id, [doc.id], { model: "test", connectionId: "codex" }, "课程总览", 9);
  root.level = "course"; root.threadId = "generator-thread";
  root.turns = [
    { id: randomUUID(), key: "plan", prompt: "内部规划秘密".repeat(10000), answer: "中间分析", sources: [source], images: ["generation-image.png"], pages: [], state: "completed" },
    { id: randomUUID(), key: "guide", prompt: "分析审稿过程不要继承", answer: summary, sources: [source], images: ["generation-image.png"], pages: [], state: "completed", runtimeTurnId: "generator-turn" },
  ];
  root.checkpoint = checkpoint(root, "fork"); store.put("knowledgeSession", root);
  const revision: KnowledgeRevision = { id: randomUUID(), courseId: course.id, kind: "guide", courseSessionId: root.id, documentIds: [doc.id], state: "completed", summary, settings: root.settings, total: 9, chapters: [], pages: [], createdAt: doc.createdAt, checkpoint: root.checkpoint, frameworkSources: [source], publication: "adopted" };
  store.put("knowledge", revision); store.put("course", { ...course, knowledgeRevisionId: revision.id });
  const config = { store, resolve: async (settings: object) => ({ settings, connection: { id: "codex", protocol: "codex" }, model: { model: "test", contextWindow: 32000 } }) } as unknown as AIConfig;
  return { store, dir, doc, course, root, revision, config, close() { store.close(); assert.ok(path.resolve(dir).startsWith(path.join(os.tmpdir(), "learning-background-"))); rmSync(dir, { recursive: true, force: true }); } };
}

test("首问继承最终总览与资料目录，不带生成提示词、原文、图片或远端生成线程", async () => {
  const f = fixture();
  try {
    prepareGuideBackground(f.store, f.revision);
    const chat = new ChatService(f.store, {} as Codex, () => {}, async () => {});
    const turn = chat.create("解释当前页", { conversationId: "", courseId: f.course.id, documentId: f.doc.id, page: 1, rotation: 0, selectedText: "", scope: "page", extraPages: [] }, randomUUID());
    const root = f.store.conversation(turn.conversationId)!.readingSeed!;
    assert.equal(root.sessionId, f.revision.checkpoint!.sessionId);
    assert.equal(turn.snapshot.knowledgeSnapshot?.summary, f.revision.summary);
    assert.equal(root.threadId, undefined); assert.equal(root.turnId, undefined);
    assert.equal(f.store.get<KnowledgeReadSession>("knowledgeSession", f.root.id)?.threadId, "generator-thread");
    const contexts = new LearningContexts(f.store, (() => { throw Error("首问不应调用模型分析课件"); }) as KnowledgeEngineFactory, () => {});
    const seed = await contexts.ensureDocument(root, f.doc.id, { model: "test" }, new AbortController().signal);
    const history = learningHistory(f.store, seed), text = JSON.stringify(history);
    assert.match(text, /已生成的课程介绍/); assert.match(text, /有限自动机.pdf/);
    assert.doesNotMatch(text, /内部规划秘密|分析审稿过程|不应自动发送的整份原文|generation-image/);
    assert.ok(history.every(h => !h.images.length && h.sources.every(s => s.text === "" && !s.image)));
    assert.equal(f.store.all("learningBackground").length, 1);
    assert.deepEqual(await contexts.ensureDocument(root, f.doc.id, { model: "another" }, new AbortController().signal), seed);
    const restored = await portableContext(f.config, {}, seed, [], 1000, new AbortController().signal);
    assert.ok(restored.some(h => h.text === f.revision.summary));
    assert.ok(restored.reduce((n, h) => n + h.text.length, 0) < 3000);
  } finally { f.close(); }
});

test("修订总览替换旧总览，不携带旧生成父链，既有会话保留固定版本", () => {
  const f = fixture();
  try {
    const older = learningHistory(f.store, f.root.checkpoint);
    const node = createReadingSession(f.store, f.course.id, [f.doc.id], {}, "修订总览", 9, undefined, f.root.checkpoint);
    node.level = "course";
    node.turns = [{ ...f.root.turns[1], id: randomUUID(), answer: "新版完整总览" }];
    node.checkpoint = checkpoint(node, "context"); f.store.put("knowledgeSession", node);
    const revision = { ...f.revision, id: randomUUID(), summary: "新版完整总览", courseSessionId: node.id, checkpoint: node.checkpoint };
    f.store.put("knowledge", revision); prepareGuideBackground(f.store, revision);
    const current = learningHistory(f.store, node.checkpoint);
    assert.equal(current.length, 1); assert.equal(current[0].answer, "新版完整总览");
    assert.deepEqual(learningHistory(f.store, f.root.checkpoint), older);
  } finally { f.close(); }
});

test("长总览完整继承，估算输入变化不提前压缩或丢弃末段", async t => {
  const summary = "应保留的最终学习内容。".repeat(6000) + "原文尾段";
  const f = fixture(summary);
  try {
    let calls = 0;
    t.mock.method(AIRuntime.prototype, "worker", () => { calls++; throw Error("尚未确认容量不足，不应提前调用模型"); });
    const progress: Omit<TurnProgress, "updatedAt">[] = [];
    await portableContext(f.config, {}, f.root.checkpoint, [], 8000, new AbortController().signal, { onProgress: p => progress.push(p) });
    assert.equal(calls, 0); assert.equal(progress[0].stage, "background");
    const contexts = new LearningContexts(f.store, (() => { throw Error("无需分析"); }) as KnowledgeEngineFactory, () => {});
    const seed = await contexts.ensureDocument(f.root.checkpoint!, f.doc.id, {}, new AbortController().signal);
    const result = await portableContext(f.config, {}, seed, [], 400000, new AbortController().signal);
    assert.equal(calls, 0); assert.ok(result.some(h => h.text.includes(summary)));
    assert.equal(f.store.all("portableContext").length, 0);
  } finally { f.close(); }
});

test("取消的背景请求不影响另一请求完整读取", async () => {
  const summary = "最终总览长内容".repeat(4000), f = fixture(summary);
  try {
    const a = new AbortController(), b = new AbortController(); a.abort();
    const [first, second] = await Promise.allSettled([
      portableContext(f.config, {}, f.root.checkpoint, [], 8000, a.signal),
      portableContext(f.config, {}, f.root.checkpoint, [], 8000, b.signal),
    ]);
    assert.equal(first.status, "rejected"); assert.equal(second.status, "fulfilled");
    if (second.status === "fulfilled") assert.ok(second.value.some(h => h.text.includes(summary)));
  } finally { f.close(); }
});
