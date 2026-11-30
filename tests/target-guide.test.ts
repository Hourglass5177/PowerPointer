import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.ts";
import { TargetGuideReader, normalizeGuideLinks, parseGuidePlan } from "../server/target-guide.ts";
import { defaultGuidePresets, TARGET_GUIDE_VERSION } from "../shared/guide.ts";
import { confirmMaterialPurpose, materialContext, materialSnapshots, saveMaterialNote } from "../server/material-context.ts";
import { checkpoint, createReadingSession } from "../server/knowledge-sessions.ts";
import { inheritedGuide, LearningContexts } from "../server/learning-nodes.ts";
import { Scheduler } from "../server/scheduler.ts";
import { PersistentKnowledgeRuntime, type KnowledgeEngine, type ReadInput } from "../server/knowledge-runtime.ts";
import type { AIConfig } from "../server/ai-config.ts";
import type { Codex } from "../server/codex.ts";
import type { Course, Document, KnowledgeReadSession, KnowledgeRevision, KnowledgeReadTurn } from "../shared/types.ts";
import type { RetryOptions } from "../server/ai-retry.ts";
import { questionStatistics } from "../server/guide-quality.ts";

function fixture(retryOptions: RetryOptions = { wait: async () => {}, random: () => .5 }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "target-guide-")), store = new Store(dir); mkdirSync(path.join(dir, "attachments"));
  const docs: Document[] = ["a", "b", "c"].map((s, i) => ({ id: s.repeat(64), name: `${i + 1}-Lecture.pdf`, pages: 3, indexedPages: 3, indexStatus: "ready", page: 1, rotation: 0, zoom: 1, createdAt: new Date().toISOString() }));
  for (const doc of docs) { store.put("document", doc); for (let p = 1; p <= 3; p++) store.page(doc.id, p, `第${p}页：完整概念正文与习题依据。`.repeat(8)); }
  const course = store.put<Course>("course", { id: randomUUID(), name: "测试课程", documentIds: docs.map(d => d.id), selectedDocumentIds: docs.map(d => d.id), files: [], changes: [], createdAt: "2026-11-18", updatedAt: "2026-11-18" });
  const calls: { sid: string; input: ReadInput }[] = []; let active = 0, max = 0;
  let after = (_input: ReadInput) => {};
  let before = (_sid: string, _input: ReadInput) => {};
  let reviewIssues = (): string[] => [];
  const factory = (): KnowledgeEngine => ({ capacity: async () => 32000, outline: async () => "", close: async () => {}, read: async (sid, input, signal) => {
    signal.throwIfAborted(); const s = store.get<KnowledgeReadSession>("knowledgeSession", sid)!;
    const done = s.turns.find(t => t.key === input.key && t.state === "completed"); if (done) return done;
    calls.push({ sid, input });
    before(sid, input);
    if (input.key.startsWith("evidence")) { active++; max = Math.max(max, active); await new Promise(r => setTimeout(r, 15)); active--; signal.throwIfAborted(); }
    const answer = input.key.startsWith("review:") ? JSON.stringify({ issues: reviewIssues() }) : input.key.startsWith("questions-") ? JSON.stringify({ complete: true, questions: [1, 2].map(n => ({ questionId: `二、1（${n}）`, type: "构造题", topics: ["自动机"], task: "构造并运行", points: null, scoreGroup: { questionId: "二、1", points: 8 }, sourceIds: [input.sources![0].id] })) }) : input.key.startsWith("plan") ? JSON.stringify({ documents: docs.map(d => ({ documentId: d.id, purpose: "lecture", focus: "核心概念", pages: [1, 2] })) }) : (input.key.startsWith("guide:teaching-repair") ? `修订稿${input.key}\n` : "") + (input.sources || []).map(s => `[第${s.page}页](source:${s.id})`).join(" ");
    const turn: KnowledgeReadTurn = { id: randomUUID(), key: input.key, prompt: input.prompt, sources: input.sources || [], answer, state: "completed", images: [], pages: [] };
    s.turns.push(turn); s.checkpoint = checkpoint(s, "context"); store.put("knowledgeSession", s); after(input); return turn;
  } });
  const create = () => store.put<KnowledgeRevision>("knowledge", { id: randomUUID(), kind: "guide", cacheVersion: TARGET_GUIDE_VERSION, courseId: course.id, documentIds: docs.map(d => d.id), state: "building", pages: [], chapters: [], total: 9, summary: "", createdAt: new Date().toISOString(), settings: { model: "test", connectionId: "codex", webSearch: false }, guide: { preset: { ...structuredClone(defaultGuidePresets[0]), images: "text" }, materials: materialSnapshots(store, docs.map(d => d.id), course.id) } });
  const indexer = async (_store: Store, id: string) => ({ id, version: 1, outline: [], pages: [1, 2, 3].map(page => ({ page, heading: "概念", characters: 120, images: 0, drawings: 0, formula: false, visual: false })) });
  const updates: KnowledgeRevision[] = [];
  const reader = new TargetGuideReader(store, factory, r => { updates.push(structuredClone(r)); return store.put("knowledge", r); }, indexer, retryOptions);
  return { store, dir, docs, course, calls, create, reader, updates, peak: () => max, review(fn: typeof reviewIssues) { reviewIssues = fn; }, before(fn: typeof before) { before = fn; }, after(fn: typeof after) { after = fn; }, clean() { store.close(); assert.ok(path.resolve(dir).startsWith(path.join(os.tmpdir(), "target-guide-"))); rmSync(dir, { recursive: true, force: true }); } };
}

test("超时只重试失败批次，已完成的资料和同文件前一批不重跑", async () => {
  const waits: number[] = [], f = fixture({ random: () => .5, wait: async ms => { waits.push(ms); } });
  f.store.put("aiModelPolicy", { id: JSON.stringify(["codex", "test"]), model: "test", execution: { batchPages: 2 } });
  try {
    // Force three batches in the first document, with distinct page content.
    for (let page = 1; page <= 3; page++) f.store.page(f.docs[0].id, page, `第${page}页不同内容。`.repeat(1700));
    let failures = 0;
    f.before((sid, input) => { if (f.store.get<KnowledgeReadSession>("knowledgeSession", sid)?.documentId === f.docs[0].id && input.key === "evidence:1" && failures++ < 2) throw Error("workspace routing discovery timed out"); });
    const r = f.create(); await f.reader.run(r.id, new AbortController().signal);
    const saved = f.store.get<KnowledgeRevision>("knowledge", r.id)!;
    assert.equal(saved.state, "completed", saved.error);
    const sid = saved.tasks![0].sessionId;
    assert.equal(f.calls.filter(c => c.sid === sid && c.input.key === "evidence:0").length, 1);
    assert.equal(f.calls.filter(c => c.sid === sid && c.input.key === "evidence:1").length, 3);
    assert.ok(saved.tasks!.slice(1).every(t => f.calls.filter(c => c.sid === t.sessionId).length === 2));
    assert.deepEqual(waits, [1000, 2000]);
    assert.ok(f.updates.some(r => r.retries?.some(t => t.attempt === 2 && /建立分析会话超时/.test(t.message))));
    assert.deepEqual(saved.retries, []);
  } finally { f.clean(); }
});

test("规划和最终综合也可重试；不重跑已经完成的证据任务", async () => {
  const f = fixture(), failed = new Set<string>();
  try {
    f.before((_sid, input) => { if (["plan", "guide"].includes(input.key) && !failed.has(input.key)) { failed.add(input.key); throw Error("HTTP 503"); } });
    const r = f.create(); await f.reader.run(r.id, new AbortController().signal);
    assert.equal(f.store.get<KnowledgeRevision>("knowledge", r.id)?.state, "completed");
    assert.equal(f.calls.filter(c => c.input.key === "plan").length, 2);
    assert.equal(f.calls.filter(c => c.input.key === "guide").length, 2);
    assert.equal(f.calls.filter(c => c.input.key.startsWith("evidence:")).length, 3);
  } finally { f.clean(); }
});

test("超过重试上限显示中文并保留成果，手动继续只处理失败资料", async () => {
  const f = fixture();
  try {
    f.before((sid, input) => { if (input.key.startsWith("evidence:") && f.store.get<KnowledgeReadSession>("knowledgeSession", sid)?.documentId === f.docs[0].id) throw Error("workspace routing discovery timed out"); });
    const r = f.create(); await f.reader.run(r.id, new AbortController().signal);
    const saved = f.store.get<KnowledgeRevision>("knowledge", r.id)!;
    assert.equal(saved.state, "failed"); assert.match(saved.error!, /自动重试 4 次后仍未恢复/);
    assert.equal(saved.tasks!.filter(t => t.state === "completed").length, 2);
    assert.equal(f.calls.filter(c => c.sid === saved.tasks![0].sessionId).length, 5);
    const done = saved.tasks!.filter(t => t.state === "completed").map(t => t.sessionId);
    const completedCalls = f.calls.filter(c => done.includes(c.sid)).length;
    f.before(() => {}); await f.reader.run(r.id, new AbortController().signal);
    assert.equal(f.store.get<KnowledgeRevision>("knowledge", r.id)?.state, "completed");
    assert.equal(f.calls.filter(c => done.includes(c.sid)).length, completedCalls);
  } finally { f.clean(); }
});

test("退避等待时停止生成，立即暂停且不再发送", async () => {
  const controller = new AbortController();
  const f = fixture({ wait: async (_ms, signal) => { controller.abort(); signal.throwIfAborted(); } });
  try {
    f.before(() => { throw Error("workspace routing discovery timed out"); });
    const r = f.create(); await f.reader.run(r.id, controller.signal);
    const saved = f.store.get<KnowledgeRevision>("knowledge", r.id)!;
    assert.equal(saved.state, "paused"); assert.equal(saved.error, undefined);
    assert.deepEqual(saved.retries, []); assert.equal(f.calls.length, 1);
  } finally { f.clean(); }
});
test("规划覆盖全部资料，证据并行与主会话综合；修改备注只重做受影响资料", async () => {
  const f = fixture();
  try {
    const first = f.create(); await f.reader.run(first.id, new AbortController().signal);
    const result = f.store.get<KnowledgeRevision>("knowledge", first.id)!;
    assert.equal(result.state, "completed", result.error); assert.equal(f.peak(), 3);
    assert.equal(result.coverage?.length, 3); assert.ok(result.coverage?.every(c => c.textPages.length === 3 && !c.imagePages.length));
    assert.equal(new Set(f.calls.filter(c => c.input.key.startsWith("evidence")).map(c => c.sid)).size, 3);
    const originalGoal = inheritedGuide(f.store, result.checkpoint);
    saveMaterialNote(f.store, f.docs[0].id, f.course.id, "仅复习前两章");
    assert.equal(f.store.get<Course>("course", f.course.id)?.knowledgeStale, true);
    const second = f.create(); await f.reader.run(second.id, new AbortController().signal);
    const updated = f.store.get<KnowledgeRevision>("knowledge", second.id)!;
    assert.equal(updated.state, "completed", updated.error); assert.equal(updated.reused, 2);
    assert.equal(f.calls.filter(c => c.input.key.startsWith("evidence")).length, 4);
    assert.deepEqual(inheritedGuide(f.store, result.checkpoint), originalGoal);
    assert.equal(inheritedGuide(f.store, updated.checkpoint)?.materials[0].note, "仅复习前两章");
  } finally { f.clean(); }
});
test("暂停保留完成任务，继续不会再次发送已完成证据", async () => {
  const f = fixture(), controller = new AbortController();
  try {
    f.after(input => { if (input.key.startsWith("evidence")) controller.abort(); });
    const r = f.create(); await f.reader.run(r.id, controller.signal);
    assert.equal(f.store.get<KnowledgeRevision>("knowledge", r.id)?.state, "paused");
    const finished = f.store.get<KnowledgeRevision>("knowledge", r.id)!.tasks!.filter(t => t.state === "completed"); assert.ok(finished.length);
    const counts = finished.map(t => f.calls.filter(c => c.sid === t.sessionId).length);
    f.after(() => {}); await f.reader.run(r.id, new AbortController().signal);
    assert.equal(f.store.get<KnowledgeRevision>("knowledge", r.id)?.state, "completed");
    assert.deepEqual(finished.map(t => f.calls.filter(c => c.sid === t.sessionId).length), counts);
  } finally { f.clean(); }
});

test("小资料也经过教学审稿，新学习分支继承结果与目标而不重新分析", async () => {
  const f = fixture();
  try {
    const r = f.create(); r.documentIds = [f.docs[0].id]; r.total = 3; r.guide!.materials = r.guide!.materials.slice(0, 1); f.store.put("knowledge", r);
    await f.reader.run(r.id, new AbortController().signal);
    const result = f.store.get<KnowledgeRevision>("knowledge", r.id)!;
    assert.equal(result.state, "completed", result.error); assert.deepEqual(f.calls.slice(0, 3).map(c => c.input.key), ["plan", "evidence:0", "guide"]); assert.match(f.calls[3].input.key, /^review:/); assert.equal(f.calls.length, 4);
    assert.equal(result.coverage?.[0].textPages.length, 3);
    const contexts = new LearningContexts(f.store, () => { throw Error("不应再次调用模型"); }, () => {});
    const seed = await contexts.ensureDocument(result.checkpoint!, f.docs[0].id, r.settings, new AbortController().signal);
    assert.equal(seed.level, "document"); assert.equal(inheritedGuide(f.store, seed)?.preset.id, "mastery");
    assert.equal((await contexts.ensureDocument(result.checkpoint!, f.docs[0].id, r.settings, new AbortController().signal)).sessionId, seed.sessionId);
  } finally { f.clean(); }
});
test("审稿持续修订直到通过，超过旧两轮限制且每次使用最新草稿", async () => {
  const f = fixture(); let reviews = 0;
  try {
    f.review(() => ++reviews < 5 ? [`修订问题${reviews}`] : []);
    const r = f.create(); await f.reader.run(r.id, new AbortController().signal);
    const result = f.store.get<KnowledgeRevision>("knowledge", r.id)!;
    assert.equal(result.state, "completed", result.error); assert.deepEqual(result.qualityIssues, []);
    const repairs = f.calls.filter(c => c.input.key.startsWith("guide:teaching-repair:"));
    assert.equal(repairs.length, 4); assert.equal(reviews, 5);
    repairs.slice(1).forEach((call, i) => assert.ok(call.input.prompt.includes(repairs[i].input.key)));
  } finally { f.clean(); }
});

test("升级题目分值记录只更新题目提取，复用已完成讲义和阅读计划", async () => {
  const f = fixture();
  try {
    const r = f.create(); await f.reader.run(r.id, new AbortController().signal);
    const saved = f.store.get<KnowledgeRevision>("knowledge", r.id)!;
    saved.guide!.materials[0].purpose = "exam";
    saved.tasks![0].title = "历史试卷.pdf";
    const cache = f.store.get<any>("guideEvidenceCache", saved.tasks![0].cacheKey!)!;
    delete cache.questionVersion;
    f.store.put("guideEvidenceCache", cache);
    saved.state = "paused"; f.store.put("knowledge", saved);
    const before = f.calls.length;
    await f.reader.run(r.id, new AbortController().signal);
    const result = f.store.get<KnowledgeRevision>("knowledge", r.id)!;
    assert.equal(result.state, "completed", result.error);
    assert.equal(questionStatistics(result.questions!).documents[0].knownPoints, 8);
    const updated = f.calls.slice(before);
    assert.ok(updated.some(c => c.input.key.startsWith("questions-v3-complete:")));
    assert.ok(updated.every(c => c.input.key !== "plan" && !c.input.key.startsWith("evidence:")));
    assert.ok(updated.filter(c => c.input.key.startsWith("questions-")).every(c => c.sid === saved.tasks![0].sessionId));
  } finally { f.clean(); }
});

test("规划不接受遗漏资料，过滤越界页码；后台始终留出一个交互名额", async () => {
  assert.throws(() => parseGuidePlan('{"documents":[]}', [{ id: "a", pages: 2 }]), /未覆盖/);
  assert.deepEqual(parseGuidePlan('{"documents":[{"documentId":"a","pages":[0,1,3,1]}]}', [{ id: "a", pages: 2 }])[0].pages, [1]);
  const q = new Scheduler(4, 3), s = new AbortController();
  const releases = await Promise.all([q.acquire(s.signal, true), q.acquire(s.signal, true), q.acquire(s.signal, true)]);
  let fourth = false; const queued = q.acquire(s.signal, true).then(release => { fourth = true; release(); });
  const front = await q.acquire(s.signal); assert.equal(fourth, false); front(); assert.equal(fourth, false);
  releases[0](); await queued; releases.slice(1).forEach(r => r());
});

test("用途确认必须引用实际正文，且不覆盖运行期间的新备注", () => {
  const f = fixture();
  try {
    const context = materialContext(f.store, f.docs[0].id, f.course.id);
    const source = { id: "real-page", documentId: f.docs[0].id, page: 1, text: "2025年期末考试试卷", image: false };
    const annotation = (id: string) => `<!-- material-purpose {"purpose":"exam","reason":"正文有试卷标题和题目分值","sourceIds":["${id}"]} -->`;
    confirmMaterialPurpose(f.store, context, annotation("invented"), [source]);
    assert.equal(materialContext(f.store, f.docs[0].id, f.course.id).purpose, "lecture");
    confirmMaterialPurpose(f.store, context, annotation(source.id), [source]);
    assert.equal(materialContext(f.store, f.docs[0].id, f.course.id).purpose, "exam");
    saveMaterialNote(f.store, f.docs[0].id, f.course.id, "新备注");
    confirmMaterialPurpose(f.store, context, annotation(source.id), [source]);
    assert.equal(materialContext(f.store, f.docs[0].id, f.course.id).note, "新备注");
    assert.equal(context.note, "");
  } finally { f.clean(); }
});

test("导读只修复已读取来源的链接，未知编号保持未确认", () => {
  const source = { id: "knowledge-a-p1", documentId: "a", page: 1, text: "依据", image: false };
  assert.equal(normalizeGuideLinks("[1](knowledge-a-p1) [2](source:knowledge-a-p99) [网页](https://example.org)", new Map([[source.id, source]])), "[1](source:knowledge-a-p1) 2（来源未确认） [网页](https://example.org)");
});
test("新预设在 Codex 与 API 使用相同系统要求，同阶段复用工作进程", async () => {
  const f = fixture(), systems: string[] = [], prompts: string[] = []; let spawned = 0, closed = 0;
  try {
    for (const protocol of ["codex", "openai"]) {
      const config = { applicationPolicy: () => ({}), resolve: async (settings: object) => ({ settings, connection: { id: protocol, protocol }, model: { model: "test", contextWindow: 32000 } }), usage: () => {}, vault: { get: async () => "" } } as unknown as AIConfig;
      const worker = { thread: async (_model: string, _id: string, options: any) => { systems.push(options.instructions); return "thread"; }, run: async (_id: string, prompt: string) => { prompts.push(prompt); return { text: "分析完成", status: "completed" }; }, shutdown: async () => { closed++; } } as unknown as Codex;
      const runtime = new PersistentKnowledgeRuntime(f.store, config, new Scheduler(), { worker: () => { spawned++; return worker; }, invoke: async (_connection, _key, input) => { systems.push(input.system); prompts.push(input.messages.at(-1)!.text); return { text: "分析完成", toolCalls: [] }; } });
      const s = createReadingSession(f.store, f.course.id, [f.docs[0].id], { model: "test" }, "预设", 3); s.level = "course"; s.guide = f.create().guide; f.store.put("knowledgeSession", s);
      try { await runtime.read(s.id, { key: "a", prompt: "第一阶段" }, new AbortController().signal); await runtime.read(s.id, { key: "b", prompt: "第二阶段" }, new AbortController().signal); }
      finally { await runtime.close(); }
    }
    assert.equal(spawned, 1); assert.equal(closed, 1); assert.equal(new Set(systems).size, 1);
    assert.ok(systems[0].includes(defaultGuidePresets[0].prompt)); assert.ok(prompts.every(p => !p.includes(defaultGuidePresets[0].prompt)));
  } finally { f.clean(); }
});
