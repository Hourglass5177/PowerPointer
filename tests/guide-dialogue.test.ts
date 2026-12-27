import { learningHistory } from "../server/learning-background.ts";
import { ReadingService } from "../server/reading.ts";
import { guideForView,guideSections } from "../shared/guide-view.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { Store } from "../server/store.ts";
import { KnowledgeService } from "../server/knowledge.ts";
import type { CourseService } from "../server/courses.ts";
import { ChatService } from "../server/chat.ts";
import type { Codex } from "../server/codex.ts";
import { createGuideConversation, guideSourceContext } from "../server/guide-conversations.ts";
import type { KnowledgeEngine, ReadInput } from "../server/knowledge-runtime.ts";
import { checkpoint, createReadingSession } from "../server/knowledge-sessions.ts";
import { courseRoot, inheritedGuide } from "../server/learning-nodes.ts";
import { defaultGuidePresets, type GuideQuestion } from "../shared/guide.ts";
import type { Course, Document, KnowledgeRevision, Source } from "../shared/types.ts";
import { parseQuestions, mergeQuestions, questionStatistics, questionIndex, guideCitationIssues } from "../server/guide-quality.ts";

test("试卷题号去重，试卷与作业分开统计，综合题分值只记一次", () => {
  const q: GuideQuestion = { documentId: "paper", questionId: "二.1", kind: "exam", type: "构造题", topics: ["状态机", "语言"], task: "根据规则画状态图", points: 8, sourceIds: ["p1"] };
  const rows = mergeQuestions([q, { ...q, sourceIds: ["p2"] }, { ...q, documentId: "homework", kind: "exercise", points: null }]);
  const stats = questionStatistics(rows);
  assert.equal(rows.length, 2); assert.deepEqual(rows[0].sourceIds, ["p1", "p2"]);
  assert.equal(stats.examSamples, 1); assert.equal(stats.exerciseSamples, 1);
  assert.equal(stats.documents[0].knownPoints, 8);
  assert.ok(stats.topics.every(t => t.examQuestions === 1 && t.exerciseQuestions === 1));
  assert.throws(() => mergeQuestions([q, { ...q, points: 9 }]), /分值记录不一致/);
});
test("考题提取拒绝不完整记录、其他资料引用和编造来源", () => {
  const s: Source = { id: "page", documentId: "doc", page: 1, text: "题目" };
  const question = { questionId: "1", type: "简答", topics: ["概念"], task: "解释概念", points: null, sourceIds: [s.id] };
  assert.equal(parseQuestions(JSON.stringify({ complete: true, questions: [question] }), "doc", "exam", [s]).length, 1);
  assert.throws(() => parseQuestions(JSON.stringify({ complete: false, questions: [question] }), "doc", "exam", [s]));
  assert.throws(() => parseQuestions(JSON.stringify({ complete: true, questions: [question] }), "other", "exam", [s]), /未经读取/);
  assert.ok(guideCitationIssues("[题目](source:fake)", [s], ["doc"]).length);
});

test("多个小问共用总分时保留总分且只累计一次", () => {
  const source: Source = { id: "p1", documentId: "paper", page: 1, text: "第1题共8分，含两个小问" };
  const raw = { type: "解答题", topics: ["DFA"], task: "构造并运行自动机", points: null, scoreGroup: { questionId: "二、1", points: 8 }, sourceIds: ["p1"] };
  const questions = parseQuestions(JSON.stringify({ complete: true, questions: [{ ...raw, questionId: "二、1（1）" }, { ...raw, questionId: "二、1（2）" }] }), "paper", "exam", [source]);
  const stats = questionStatistics([...questions, { ...questions[0], questionId: "二、2", points: 92, scoreGroup: undefined }]);
  assert.equal(stats.documents[0].knownPoints, 100);
  assert.equal(stats.documents[0].unscoredQuestions, 0);
  assert.deepEqual(stats.documents[0].sharedScoreGroups, [{ questionId: "二、1", points: 8 }]);
  assert.match(questionIndex(questions, [source]), /二、1合计8分/);
  assert.throws(() => questionStatistics([questions[0], { ...questions[1], scoreGroup: { questionId: "二、1", points: 10 } }]), /共用分值记录不一致/);
});
function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "guide-dialogue-")), store = new Store(dir);
  const docs = ["a", "b"].map(ch => store.put<Document>("document", { id: ch.repeat(64), name: `${ch}.pdf`, pages: 3, indexedPages: 3, indexStatus: "ready", page: 2, rotation: 0, zoom: 1, createdAt: "2026-11-18" }));
  const course = store.put<Course>("course", { id: randomUUID(), name: "测试课", documentIds: docs.map(d => d.id), selectedDocumentIds: docs.map(d => d.id), files: [], changes: [], createdAt: "2026-11-18", updatedAt: "2026-11-18" });
  const session = createReadingSession(store, course.id, course.documentIds, {}, "课程", 6); session.level = "course";
  session.guide = { preset: structuredClone(defaultGuidePresets[1]), materials: [], learnerRequest: "我从零基础开始" };
  session.checkpoint = checkpoint(session, "context"); store.put("knowledgeSession", session);
  const base = store.put<KnowledgeRevision>("knowledge", { id: randomUUID(), kind: "guide", courseId: course.id, documentIds: course.documentIds, state: "completed", summary: "原版总览", settings: {}, createdAt: "2026-11-18", pages: [], chapters: [], total: 6, guide: session.guide, checkpoint: session.checkpoint, courseSessionId: session.id });
  course.knowledgeRevisionId = base.id; store.put("course", course);
  const courses = { get: (id: string) => store.get<Course>("course", id)!, save: (c: Course) => store.put("course", c) } as CourseService;
  const knowledge = new KnowledgeService(store, courses, async () => "", () => {});
  return { store, docs, course, base, courses, knowledge, clean() { store.close(); assert.ok(path.resolve(dir).startsWith(path.join(os.tmpdir(), "guide-dialogue-"))); rmSync(dir, { recursive: true, force: true }); } };
}
test("总览草稿不进入课程背景，采用保留旧版与历史会话，重复采用幂等", () => {
  const f = fixture();
  try {
    const existing = createGuideConversation(f.store, f.course, f.base);
    const draft = f.store.put<KnowledgeRevision>("knowledge", { ...f.base, id: randomUUID(), summary: "改稿", publication: "draft", baseRevisionId: f.base.id, guide: undefined });
    assert.equal(courseRoot(f.store, f.course.id, f.docs[0].id).sessionId, f.base.checkpoint!.sessionId);
    assert.equal(f.store.get<Course>("course", f.course.id)?.knowledgeRevisionId, f.base.id);
    f.knowledge.adopt(draft.id, f.base.id);
    assert.equal(f.store.get<Course>("course", f.course.id)?.knowledgeRevisionId, draft.id);
    assert.equal(f.knowledge.adopt(draft.id, f.base.id).publication, "adopted");
    assert.equal(f.store.get<KnowledgeRevision>("knowledge", f.base.id)?.summary, "原版总览");
    assert.deepEqual(f.store.conversation(existing.id)?.readingSeed, JSON.parse(JSON.stringify(existing.readingSeed)));
    const stale = f.store.put<KnowledgeRevision>("knowledge", { ...draft, id: randomUUID(), publication: "draft" });
    assert.throws(() => f.knowledge.adopt(stale.id, draft.id), /已有更新/);
    const unfinished = f.store.put<KnowledgeRevision>("knowledge", { ...stale, id: randomUUID(), qualityIssues: ["缺少课程解释"] });
    assert.throws(() => f.knowledge.adopt(unfinished.id, draft.id), /尚未完整/);
  } finally { f.clean(); }
});

test("未发送的总览对话不保存，校验失败不留下空会话", () => {
  const f = fixture();
  try {
    const draft = createGuideConversation(f.store, f.course);
    assert.equal(f.store.conversation(draft.id), undefined);
    assert.throws(() => f.knowledge.start(f.course.id, {}, { kind: "guide", documentIds: [] }), /先选择/);
    assert.equal(f.store.all("conversation").length, 0);
  } finally { f.clean(); }
});
test("总览会话继承个性化要求，提问使用全部课程资料并清空页选区", () => {
  const f = fixture();
  try {
    const c = createGuideConversation(f.store, f.course, f.base);
    assert.equal(f.store.turnsOf(c.id).length, 1);
    assert.equal(inheritedGuide(f.store, c.readingSeed)?.learnerRequest, "我从零基础开始");
    const service = new ChatService(f.store, {} as Codex, () => {}, async () => {});
    const turn = service.create("第一章与第二章有什么关系", { documentId: f.docs[0].id, conversationId: c.id, page: 2, rotation: 90, scope: "page", selectedText: "旧选区", extraPages: [3] }, randomUUID());
    assert.equal(turn.snapshot.scope, "full"); assert.equal(turn.snapshot.selectedText, ""); assert.deepEqual(turn.snapshot.extraPages, []);
    assert.deepEqual(turn.snapshot.documentIds, f.course.documentIds); assert.equal(turn.snapshot.knowledgeSnapshot?.summary, "原版总览");
    assert.equal(f.store.conversation(c.id)?.readingSeed?.level, "course");
  } finally { f.clean(); }
});

test("资料增减后原总览对话可发送，冻结最新范围并标明新增和移出资料", () => {
  const f = fixture();
  try {
    f.base.frameworkSources = f.docs.map(d => ({ id: d.id, documentId: d.id, page: 1, text: "原资料" }));
    f.store.put("knowledge", f.base);
    const c = createGuideConversation(f.store, f.course, f.base);
    const added = f.store.put("document", { ...f.docs[0], id: "c".repeat(64), name: "作业2.pdf" });
    f.course.documentIds.push(added.id); f.course.selectedDocumentIds = [f.docs[0].id, added.id]; f.course.knowledgeStale = true; f.store.put("course", f.course);
    const service = new ChatService(f.store, {} as Codex, () => {}, async () => {}), requestId = randomUUID();
    const input = { documentId: added.id, conversationId: c.id, page: 1, rotation: 0, scope: "full" as const, selectedText: "", extraPages: [] };
    const turn = service.create("我补充了作业2，请增量更新总览，不要大改", input, requestId);
    assert.equal(service.create(turn.question, input, requestId).id, turn.id);
    assert.deepEqual(turn.snapshot.documentIds, [f.docs[0].id, added.id]);
    assert.equal(turn.snapshot.knowledgeRevisionId, f.base.id);
    assert.equal(turn.snapshot.knowledgeSnapshot?.summary, "原版总览");
    assert.deepEqual(turn.snapshot.knowledgeSnapshot?.sources.map(s => s.documentId), [f.docs[0].id]);
    assert.match(guideSourceContext(f.store, turn), /作业2.pdf/);
    assert.ok(guideSourceContext(f.store, turn).includes(`新增资料：["${added.id}"]；移出资料：["${f.docs[1].id}"]`));
    assert.deepEqual(f.store.get<KnowledgeRevision>("knowledge", f.base.id)?.documentIds, f.docs.map(d => d.id));
  } finally { f.clean(); }
});

test("新增作业改稿保留旧题、提取新题且不重复计入答案，采用后覆盖新资料", async () => {
  const f = fixture();
  try {
    const source = (d: Document): Source => ({ id: `knowledge-${d.id.slice(0, 12)}-p1`, documentId: d.id, documentName: d.name, page: 1, text: "已读取的原题正文", coverage: "full" });
    f.base.frameworkSources = f.docs.map(source);
    const oldQuestion: GuideQuestion = { documentId: f.docs[0].id, questionId: "1", type: "构造题", topics: ["自动机"], task: "原题", points: 8, kind: "exercise", sourceIds: [source(f.docs[0]).id] };
    f.base.questions = [oldQuestion]; f.store.put("knowledge", f.base);
    const c = createGuideConversation(f.store, f.course, f.base);
    const additions = ["作业2.pdf", "作业2官方答案.pdf"].map((name, i) => f.store.put<Document>("document", { ...f.docs[0], id: (i ? "d" : "c").repeat(64), name, pages: 1 }));
    for (const doc of additions) f.store.page(doc.id, 1, `${doc.name}：构造状态机。`.repeat(10));
    f.course.documentIds = [...f.course.documentIds, ...additions.map(d => d.id)]; f.course.selectedDocumentIds = [...f.course.documentIds]; f.course.knowledgeStale = true; f.store.put("course", f.course);
    const service = new ChatService(f.store, {} as Codex, () => {}, async () => {});
    const turn = service.create("补充作业及官方答案，保留原结构", { documentId: f.docs[0].id, conversationId: c.id, page: 1, rotation: 0, scope: "full", selectedText: "", extraPages: [] });
    const calls: ReadInput[] = [];
    const engine: KnowledgeEngine = { close: async () => {}, outline: async () => "", read: async (_id, input) => {
      calls.push(input);
      const questions = input.key.startsWith(`questions:${additions[0].id}`) ? [{ ...oldQuestion, questionId: "2", task: "新增作业题", sourceIds: [input.sources![0].id] }] : [];
      return { id: randomUUID(), key: input.key, prompt: input.prompt, answer: JSON.stringify(input.key === "review" ? { issues: [] } : { complete: true, questions }), sources: input.sources || [], images: [], pages: [], state: "completed" };
    } };
    const knowledge = new KnowledgeService(f.store, f.courses, async () => "", () => {}, () => engine);
    const sources = [...f.base.frameworkSources, ...additions.map(source)];
    await assert.rejects(knowledge.propose(c.id, turn, "缺少新增资料引用", sources, new AbortController().signal), /缺少有效引用/);
    const text = sources.map(s => `[${s.documentName}](source:${s.id})`).join("\n");
    const revised = await knowledge.propose(c.id, turn, text, sources, new AbortController().signal);
    assert.equal(revised.state, "completed"); assert.equal(revised.publication, "draft");
    assert.deepEqual(revised.documentIds, f.course.selectedDocumentIds); assert.equal(revised.total, 8);
    assert.equal(calls.filter(c => c.key.startsWith("questions:")).length, 2);
    assert.deepEqual(revised.questions?.map(q => q.documentId), [f.docs[0].id, additions[0].id]);
    assert.match(revised.summary, /新增作业题/); assert.ok(revised.frameworkSources?.some(s => s.documentId === additions[1].id));
    assert.deepEqual(revised.guide?.materials.map(m => m.documentId), f.course.selectedDocumentIds);
    assert.deepEqual(revised.checkpoint?.documentIds, f.course.selectedDocumentIds);
    assert.equal(f.store.get<Course>("course", f.course.id)?.knowledgeRevisionId, f.base.id);
    knowledge.adopt(revised.id, f.base.id);
    assert.equal(f.store.get<Course>("course", f.course.id)?.knowledgeRevisionId, revised.id);
    assert.equal(f.store.get<Course>("course", f.course.id)?.knowledgeStale, false);
    assert.equal(f.store.get<KnowledgeRevision>("knowledge", f.base.id)?.summary, "原版总览");
  } finally { f.clean(); }
});

test("移出资料后改稿移除旧来源与题目，发送后再次变更范围则拒绝保存", async () => {
  const f = fixture();
  try {
    f.base.frameworkSources = f.docs.map(d => ({ id: d.id, documentId: d.id, page: 1, text: "原资料", coverage: "full" }));
    f.base.questions = [{ documentId: f.docs[1].id, questionId: "1", type: "简答", topics: ["概念"], task: "移出的题目", points: null, kind: "exercise", sourceIds: [f.docs[1].id] }];
    f.store.put("knowledge", f.base);
    const c = createGuideConversation(f.store, f.course, f.base);
    f.course.selectedDocumentIds = [f.docs[0].id]; f.store.put("course", f.course);
    const service = new ChatService(f.store, {} as Codex, () => {}, async () => {});
    const turn = service.create("移出第二份资料", { documentId: f.docs[0].id, conversationId: c.id, page: 1, rotation: 0, scope: "full", selectedText: "", extraPages: [] });
    let duringReview = () => {};
    const engine: KnowledgeEngine = { close: async () => {}, outline: async () => "", read: async (_id, input) => { duringReview(); return { id: randomUUID(), key: input.key, prompt: input.prompt, answer: '{"issues":[]}', sources: input.sources || [], images: [], pages: [], state: "completed" }; } };
    const knowledge = new KnowledgeService(f.store, f.courses, async () => "", () => {}, () => engine);
    const text = `[保留资料](source:${f.docs[0].id})`;
    const revised = await knowledge.propose(c.id, turn, text, [], new AbortController().signal);
    assert.deepEqual(revised.documentIds, [f.docs[0].id]); assert.deepEqual(revised.questions, []);
    assert.deepEqual(revised.frameworkSources?.map(s => s.documentId), [f.docs[0].id]);
    assert.equal(revised.total, 3);
    duringReview = () => { f.course.selectedDocumentIds = f.docs.map(d => d.id); f.store.put("course", f.course); };
    await assert.rejects(knowledge.propose(c.id, turn, text, [], new AbortController().signal), /生成期间课程资料又有变化/);
    await assert.rejects(knowledge.propose(c.id, turn, text, [], new AbortController().signal), /发送后课程资料又有变化/);
  } finally { f.clean(); }
});

test("已保存的未通过审稿草稿可继续修订，并复用该稿的题目记录", async () => {
  const f = fixture();
  try {
    const c = createGuideConversation(f.store, f.course, f.base);
    const partial = f.store.put<KnowledgeRevision>("knowledge", { ...f.base, id: randomUUID(), state: "partial", publication: "draft", conversationId: c.id, summary: "已完成的增量草稿", qualityIssues: ["补足题目条件"], frameworkSources: f.docs.map(d => ({ id: d.id, documentId: d.id, page: 1, text: "原题" })), questions: [{ documentId: f.docs[0].id, questionId: "1", type: "构造", topics: ["DFA"], task: "已提取的新题", kind: "exercise", points: 20, sourceIds: [f.docs[0].id] }] });
    const first = f.store.turnsOf(c.id)[0]; f.store.put("turn", { ...first, guideRevisionId: partial.id });
    const chat = new ChatService(f.store, {} as Codex, () => {}, async () => {});
    const turn = chat.create("从已保存草稿继续修订", { documentId: f.docs[0].id, conversationId: c.id, scope: "full", page: 1, rotation: 0, selectedText: "", extraPages: [] });
    assert.equal(turn.snapshot.knowledgeRevisionId, partial.id);
    assert.equal(turn.snapshot.knowledgeSnapshot?.summary, partial.summary);
    assert.match(guideSourceContext(f.store, turn), /补足题目条件/);
    const calls: ReadInput[] = [], progress: string[] = [];
    const engine: KnowledgeEngine = { close: async () => {}, outline: async () => "", read: async (_id, input) => { calls.push(input); return { id: randomUUID(), key: input.key, prompt: input.prompt, answer: '{"issues":[]}', sources: input.sources || [], images: [], pages: [], state: "completed" }; } };
    const knowledge = new KnowledgeService(f.store, f.courses, async () => "", () => {}, () => engine);
    const revised = await knowledge.propose(c.id, turn, f.docs.map(d => `[原题](source:${d.id})`).join("\n"), [], new AbortController().signal, detail => progress.push(detail));
    assert.equal(revised.state, "completed"); assert.deepEqual(revised.questions, partial.questions);
    assert.deepEqual(calls.map(c => c.key), ["review"]); assert.match(calls[0].prompt, /补足题目条件/);
    assert.ok(progress.some(p => p.includes("正在检查改稿")));
  } finally { f.clean(); }
});

test("总览分支固定起点、保留引用选区，编辑排除目标回答，父会话和后续轮次不受影响",()=>{
  const f=fixture();
  try{
    f.base.requestTurnId=randomUUID();
    f.store.put("knowledge",f.base);
    const c=createGuideConversation(f.store,f.course,f.base);
    const root=f.store.turnsOf(c.id)[0];
    const prefix=["甲","乙","丙"].map((word,i)=>f.store.put("turn",{...root,id:randomUUID(),guideRevisionId:undefined,
      question:"问题"+word,answer:"回答"+word,snapshot:{...root.snapshot,guideQuote:"选区"+word,knowledgeRevisionId:f.base.id},
      threadTurnId:"step"+i,runtimeThreadId:"original",contextVersion:"test"}));
    const a=createGuideConversation(f.store,f.course,f.base,{turnId:prefix[1].id});
    const b=createGuideConversation(f.store,f.course,f.base,{turnId:prefix[1].id,before:true});
    assert.deepEqual(f.store.turnsOf(c.id).map(t=>t.id),[root.id,...prefix.map(t=>t.id)]);
    assert.equal(a.readingSeed?.turnId,"step1");
    assert.equal(b.readingSeed?.turnId,"step0");
    assert.deepEqual(learningHistory(f.store,a.readingSeed).map(t=>t.answer),["原版总览","回答甲","回答乙"]);
    assert.match(learningHistory(f.store,b.readingSeed).at(-1)!.prompt,/选区甲/);
    assert.equal(f.store.turnsOf(a.id).length,1);
    const reading=new ReadingService(f.store,async()=>{},()=>{},()=>{},()=>{});
    const layout={x:.1,y:.2,width:400,height:440,minimized:false};
    const selection={id:randomUUID(),kind:"answer" as const,documentId:f.docs[0].id,page:1,rotation:0,text:"选中一段话"};
    const pane=reading.create({id:randomUUID(),selection:{...selection,turnId:prefix[1].id},conversationId:c.id,settings:{},layout});
    assert.equal(pane.readingSeed?.sessionId,a.readingSeed?.sessionId);
    assert.equal(pane.selection.guideRevisionId,f.base.id);
    const doc=reading.create({id:randomUUID(),selection:{...selection,guideRevisionId:f.base.id},courseId:f.course.id,settings:{},layout});
    assert.equal(doc.readingSeed?.sessionId,f.base.checkpoint?.sessionId);
  }finally{f.clean()}
});
test("临时提问范围与课程选择相互独立，浏览只带引用过的来源，增量读取复用未变消息",()=>{
  const f=fixture();
  try{
    const refs=f.docs.map((d,i)=>({id:"ref"+i,documentId:d.id,page:1,text:"内容"+i}));
    Object.assign(f.base,{frameworkSources:refs, summary:"原稿 [页](source:ref0)"});
    f.store.put("knowledge",f.base);
    assert.equal(guideForView(f.base).frameworkSources?.length,1);
    const c=createGuideConversation(f.store,f.course,f.base);
    const chat=new ChatService(f.store,{} as Codex,()=>{},async()=>{});
    const scope=[f.docs[1].id];
    const input={documentId:scope[0], conversationId:c.id, guideScope:scope, guideStyle:"short" as const,
      guideQuote:"选区", scope:"full" as const,page:1,rotation:0,selectedText:"",extraPages:[]};
    assert.throws(()=>chat.create("问题",{...input,guideScope:[scope[0],"invalid"]},randomUUID()),/范围/);
    const t=chat.create("问题",input,randomUUID());
    assert.equal(t.snapshot.knowledgeSnapshot,undefined);
    assert.deepEqual(t.snapshot.documentIds,scope);
    assert.equal(f.store.get<Course>("course",f.course.id)?.selectedDocumentIds.length,2);
    const before=f.store.guideView(c.id);
    f.store.put("turn",{...t,answer:"答案 [页](source:ref1)",toolSources:refs});
    const next=f.store.guideView(c.id);
    assert.equal(before[0],next[0]);assert.notEqual(before[1],next[1]);
    assert.deepEqual(next[1].toolSources?.map(s=>s.id),["ref1"]);
  }finally{f.clean()}
});
test("局部采用保留其余章节和原版继承关系，可恢复之前的总览",()=>{
  const f=fixture();
  try{
    const sources=f.docs.map((d,i)=>({id:"ref"+i,documentId:d.id,page:1,text:"来源"}));
    const summary="## 甲\n原文 [页](source:ref0)\n\n## 乙\n保持 [页](source:ref1)";
    const base=f.store.put<KnowledgeRevision>("knowledge",{...f.base,publication:"adopted",guide:undefined,frameworkSources:sources,summary});
    const draft=f.store.put<KnowledgeRevision>("knowledge",{...base,baseRevisionId:base.id,id:randomUUID(),publication:"draft",summary:summary.replace("原文","修订").replace("保持","其他")});
    const merged=f.knowledge.adopt(draft.id,base.id,{section:guideSections(summary)[0].key});
    assert.notEqual(merged.id,draft.id);assert.equal(merged.summary,summary.replace("原文","修订"));
    assert.equal(learningHistory(f.store,merged.checkpoint)[0].answer,merged.summary);
    assert.equal(f.knowledge.get(base.id).summary,summary);
    assert.equal(f.knowledge.adopt(base.id,merged.id,{restore:true}).summary,summary);
  }finally{f.clean()}
});
