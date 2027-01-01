import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { setImmediate as turn } from "node:timers/promises";
import type { Document } from "../shared/types.ts";
import { clipToken, mergeStudy, studyKey } from "../shared/study-notes.ts";
import { StudyTasks } from "../server/study-tasks.ts";
import { examIndex, examMatches } from "../server/study-exams.ts";
import { StudyExamReader } from "../server/study-exam-reader.ts";
import { parseStudy, studyBatches, splitStudyBatch, studyPrompt } from "../server/study-content.ts";
import { NotesService } from "../server/notes.ts";
import { Store } from "../server/store.ts";
import { studyContext, studySource } from "../server/study-context.ts";
import { StudyPages, StudySession } from "../server/study-session.ts";
import type { AIWorker, ToolBroker } from "../server/ai-runtime.ts";
import { Codex } from "../server/codex.ts";

const scope = { documentId: "a".repeat(64) };
const options = { sections: [] as string[], request: "讲清前提", settings: { model: "demo" } };
function fixture(t: TestContext, count = 3, pictures: number[] = []) {
  const dir = mkdtempSync(path.join(tmpdir(), "study-tests-")),
    store = new Store(dir);
  const doc = {
    id: scope.documentId,
    name: "计算机网络",
    page: 1,
    pages: count,
    indexStatus: "ready",
    indexedPages: count,
    rotation: 0,
    zoom: 1,
    createdAt: new Date().toISOString(),
  } satisfies Document;
  store.put("document", doc);
  const pages = Array.from({ length: count }, (_, i) => {
    const page = i + 1,
      visual = pictures.includes(page);
    const heading = "读取材料" + page;
    store.page(doc.id, page, heading);
    return {
      page,
      heading,
      visual,
      images: visual ? 1 : 0,
      characters: heading.length,
      drawings: 0,
      formula: false,
    };
  });
  const inputs: string[] = [];
  let respond: ConstructorParameters<typeof StudyTasks>[2] = async () => ({
    text: "## §1.1 协议 [1]\n要素\n## §1.2 电路交换 [2,3]\n建立连接 → 传送数据 → 释放连接",
  });
  const open = () =>
    new StudyTasks(
      store,
      () => {},
      async (input) => {
        inputs.push(input.prompt);
        input.usage(99);
        return respond(input);
      },
      async (s) => ({ ...s, textOnly: s.model === "plain" }),
      async () => ({ id: doc.id, version: 2, pages, outline: [] }),
    );
  const tasks = open();
  t.after(() => {
    tasks.close();
    store.close();
    rmSync(dir, { force: true, recursive: true });
  });
  return {
    tasks,
    store,
    open,
    inputs,
    pages,
    reply: (fn: typeof respond) => {
      respond = fn;
    },
  };
}

function chat(
  store: Store,
  id: string,
  index: number,
  overrides: Record<string, unknown> = {},
  deck = scope.documentId,
) {
  const createdAt = new Date(1000 * index).toISOString();
  store.put("conversation", { id, documentId: deck, title: id, createdAt, ...overrides });
  store.put("turn", {
    id: "a" + index,
    createdAt,
    conversationId: id,
    state: "completed",
    question: "问题" + index,
    answer: "回答" + index,
    snapshot: {
      documentId: deck,
      page: 1,
      sources: [{ documentId: deck, page: 1, text: "读取材料1" }],
      images: [],
    },
    runtimeThreadId: "thread" + index,
    threadTurnId: "step" + index,
    connectionId: "codex",
  });
}

test("notes prefer the selected chat, otherwise use the last completed question on this exact deck and course", (t) => {
  const { store } = fixture(t);
  chat(store, "early", 1, { pinned: true });
  chat(store, "recent", 2);
  chat(store, "archived", 3, { archived: true });
  chat(store, "guide", 4, { kind: "guide" });
  chat(store, "course", 5, { courseId: "math" });
  chat(store, "other-deck", 6, {}, "b".repeat(64));
  chat(store, "working", 7);
  store.put("turn", { ...store.turn("a7")!, state: "running" });
  const selected = studySource(store, scope, "early")!;
  assert.deepEqual(selected, { title: "early", current: true, turnId: "a1", conversationId: "early" });
  for (const id of [undefined, "working", "guide", "course", "other-deck"])
    assert.equal(studySource(store, scope, id)?.conversationId, "recent");
  assert.equal(studySource(store, { ...scope, courseId: "math" })?.conversationId, "course");
  assert.equal(studySource(store, { ...scope, courseId: "different" }), undefined);
  // The same chat continued on another file. New activity must not move the checkpoint.
  const other = store.turn("a6")!;
  store.put("turn", { ...other, conversationId: "early" });
  assert.equal(studySource(store, scope, "early")?.turnId, "a1");
  chat(store, "early", 8);
  const texts = new Map([[1, "读取材料1"]]);
  const context = studyContext(store, scope, selected, { connectionId: "codex" }, texts)!;
  assert.deepEqual(context.fork, { threadId: "thread1", turnId: "step1" });
  assert.deepEqual([...context.textPages], [1]);
  assert.equal(context.history.at(-1)?.text, "回答1");
  const portable = studyContext(store, scope, selected, { connectionId: "alternative" }, texts)!;
  assert.equal(portable.fork, undefined);
  assert.equal(portable.textPages.size, 0);
  assert.equal(portable.history.length, 2);
  store.remove("turn", "a1");
  assert.equal(studyContext(store, scope, selected, {}, texts), undefined);
});

test("one ephemeral child serves consecutive batches without touching the parent or replaying portable history", async (t) => {
  const { store } = fixture(t);
  chat(store, "selected", 1);
  const context = studyContext(store, scope, studySource(store, scope)!, { connectionId: "codex" }, new Map())!;
  const modes: string[] = [];
  const session = new StudySession(context, (mode) => modes.push(mode));
  let forks = 0,
    closed = 0;
  const worker = Object.assign(Object.create(Codex.prototype), {
    status: async () => ({ authenticated: true }),
    loaded: new Map(),
    rpc: async (method: string, params: Record<string, unknown>) => {
      assert.equal(method, "thread/fork");
      assert.equal(params.threadId, "thread1");
      assert.equal(params.lastTurnId, "step1");
      assert.equal(params.ephemeral, true);
      forks++;
      return { thread: { id: "child", ephemeral: true } };
    },
    shutdown: async () => {
      closed++;
    },
  }) as AIWorker;
  const signal = new AbortController().signal;
  let tools: ToolBroker | undefined;
  for (let i = 0; i < 2; i++) {
    const result = await session.open(
      (b) => {
        tools = b;
        return worker;
      },
      "m",
      true,
      true,
      signal,
    );
    assert.equal(result.threadId, "child");
    assert.ok(!("portableHistory" in result));
    assert.deepEqual(
      tools?.specs.map((t) => t.name),
      ["read_pages"],
    );
  }
  assert.deepEqual(modes, ["fork"]);
  assert.equal(forks, 1);
  await session.close();
  assert.equal(closed, 1);
});

test("long chats and cross-deck material use only matching discussion without a parent fork", (t) => {
  const { store } = fixture(t);
  for (let i = 1; i <= 12; i++) chat(store, "selected", i);
  const long = studyContext(store, scope, studySource(store, scope)!, { connectionId: "codex" }, new Map())!;
  assert.equal(long.fork, undefined);
  assert.equal(long.history.length, 16);
  chat(store, "course", 13);
  const item = store.turn("a13")!;
  item.snapshot.sources[0].documentId = "other";
  item.answer =
    "# 第1章\n## 通信（第1～3页）\n信源\n## 时延（第4–6页）\n### 发送时延\nL/R\n## 其他（第7页）\n未选";
  store.put("turn", item);
  const ctx = studyContext(
    store,
    scope,
    studySource(store, scope, "course")!,
    { connectionId: "codex" },
    new Map(),
  )!;
  assert.equal(ctx.fork, undefined);
  const relevant = ctx.forPages!([5]).at(-1)!.text;
  assert.match(relevant, /L\/R/);
  assert.doesNotMatch(relevant, /未选|信源/);
  assert.deepEqual(ctx.forPages!([8]), []);
});

test("resuming an old image-heavy job keeps finished pages, rebatches new material and streams only live counters", async (t) => {
  const { store, tasks, reply, pages, inputs } = fixture(t, 15);
  chat(store, "selected", 1);
  const anchor = studySource(store, scope)!;
  const batches = pages.map((p) => {
    const text = p.page === 12 ? "示意图" : "概念".repeat(65) + p.page;
    store.page(scope.documentId, p.page, text);
    Object.assign(p, { images: 2, drawings: 31, characters: text.length, heading: text, visual: true });
    return {
      slices: [{ page: p.page, start: 0, end: text.length, image: true }],
      result: p.page === 1 ? [{ title: "开头", pages: [1], text: "原稿" }] : undefined,
    };
  });
  store.put("studyJob", {
    id: studyKey(scope),
    ...options,
    scope,
    anchor,
    batches,
    settings: { connectionId: "codex", agentTools: true, reasoningEffort: "xhigh" },
    pages: pages.map((p) => p.page),
    progress: { id: "job", total: 15, completed: 1, elapsed: 2000, missing: [], sections: 1, state: "paused" },
  });
  reply(async (input) => {
    assert.deepEqual(input.images, [12]);
    assert.equal(input.settings.reasoningEffort, "xhigh");
    assert.equal(input.study!.batch.slices[0].page, 2);
    input.update({ text: "## 后续 [2,3]\n正文", sentAt: Date.now(), images: [12], tokens: 300 });
    const view = tasks.view(scope);
    assert.equal(view.progress?.live?.heading, "后续");
    assert.equal(view.progress?.live?.tokens, 300);
    assert.equal(view.progress?.completed, 1);
    assert.equal(view.preview[0].text, "原稿");
    assert.doesNotMatch(JSON.stringify(store.all("studyJob")), /后续/);
    return { text: "## 后续 [2-15]\n完成" };
  });
  tasks.action(scope, "job", "continue");
  await turn();
  assert.equal(inputs.length, 1);
  assert.deepEqual(
    tasks.view(scope).parts.map((p) => p.text),
    ["原稿", "完成"],
  );
});

test("unavailable branch falls back once before inference and includes only bounded recent Q&A", async (t) => {
  const { store } = fixture(t);
  chat(store, "selected", 12);
  const context = studyContext(store, scope, studySource(store, scope)!, { connectionId: "codex" }, new Map())!;
  const session = new StudySession(context, (mode) => assert.equal(mode, "history"));
  let forks = 0;
  const worker: AIWorker = {
    async thread(_model, id, opts) {
      assert.equal(id, undefined);
      if (opts?.forkFrom) {
        forks++;
        throw Error("no rollout found");
      }
      return "temporary";
    },
    run: async () => {
      throw Error("unexpected model call");
    },
    shutdown: async () => {},
  };
  for (let i = 0; i < 2; i++) {
    const result = await session.open(() => worker, "m", true, true, new AbortController().signal);
    assert.ok("portableHistory" in result);
    assert.equal(result.portableHistory.at(-1)?.text, "回答12");
    assert.ok(result.portableHistory.length <= 16);
  }
  assert.equal(forks, 1);
});

test("page tool sends only missing evidence and enforces the current batch, including on resume", async (t) => {
  const { pages, store, tasks, reply } = fixture(t, 3, [1, 2]);
  chat(store, "selected", 1);
  const texts = new Map([
    [1, "读".repeat(600)],
    [2, "图".repeat(600)],
    [3, "短页"],
  ]);
  const [batch] = studyBatches(pages, texts, {});
  const rendered: number[] = [];
  const reader = new StudyPages(
    batch,
    texts,
    { textPages: new Set([1]), imagePages: new Set([1]), history: [] },
    true,
    async (p) => {
      rendered.push(p);
      return "image" + p;
    },
    () => {},
  );
  assert.deepEqual(reader.unread(), [2]);
  assert.ok(reader.materials.includes("短页") && !reader.materials.includes("读".repeat(100)));
  const signal = new AbortController().signal;
  await assert.rejects(reader.read({ pages: [1, 4] }, signal));
  await assert.rejects(reader.read({ pages: [1], images: [2] }, signal));
  await assert.rejects(reader.read({ pages: [1], documentId: "other" }, signal));
  assert.equal(rendered.length, 0);
  assert.match((await reader.read({ pages: [2], images: [] }, signal)).text, /图{600}/);
  assert.deepEqual(reader.unread(), [2]);
  await reader.read({ pages: [2] }, signal);
  await reader.read({ pages: [2], images: [2] }, signal);
  assert.deepEqual(rendered, [2]);
  assert.deepEqual(reader.unread(), []);

  reply(async (input) => {
    assert.ok(input.study);
    return { text: "## 主题 [1-3]\n要点", unread: [2] };
  });
  tasks.start(scope, options);
  await turn();
  const p = tasks.view(scope).progress!;
  assert.equal(p.state, "partial");
  assert.deepEqual(p.missing, [2]);
  chat(store, "newer", 2);
  reply(async (input) => {
    assert.equal(input.study?.batch.supply, true);
    assert.deepEqual(input.images, [2]);
    assert.equal(store.all<{ anchor: { turnId: string } }>("studyJob")[0].anchor.turnId, "a1");
    return { text: "## 主题 [2]\n补读" };
  });
  tasks.action(scope, p.id, "continue");
  await turn();
  assert.equal(tasks.view(scope).progress, undefined);
});

test("one book per file, section-only update, local edits, clips, concurrent write protection and history", async (t) => {
  const { tasks, store, reply, inputs } = fixture(t);
  tasks.start(scope, options);
  assert.throws(() => tasks.start(scope, options), /已有/);
  await turn();
  const view = () => tasks.view(scope);
  const [first, second] = view().parts;
  assert.equal(view().tokens, 99);
  assert.equal(store.all("studyJob").length, 0);
  assert.equal(store.all("note").length, 0);
  assert.equal(view().parts.length, 2);
  const note = new NotesService(store, () => {}).create({ ...scope, text: "个人课堂补充" });
  reply(async () => ({ text: "## §1.1 协议 [1]\n语法、语义、同步" }));
  tasks.start(scope, { ...options, sections: [first.id] });
  const edit = tasks.books.edit(scope, first.id, first.version, {
    title: "改名",
    text: first.text + "\n" + clipToken(note.id),
  });
  await turn();
  assert.ok(!inputs[1].includes("读取材料2") && !inputs[1].includes("个人课堂补充"));
  assert.equal(view().progress?.state, "review");
  assert.equal(view().proposals[0].merged.title, "改名");
  const id = view().progress!.id;
  assert.throws(
    () => tasks.action(scope, id, "accept", [{ id: first.id, version: first.version, choice: "merge" }]),
    /新版本/,
  );
  tasks.action(scope, id, "accept", [{ id: first.id, version: edit.version, choice: "merge" }]);
  const current = view().parts[0];
  assert.match(current.text, /同步/);
  assert.ok(current.text.includes(clipToken(note.id)));
  assert.equal(current.clips[0].text, note.text);
  assert.deepEqual(view().parts[1], second);
  const restored = tasks.books.edit(scope, first.id, current.version, { restore: edit.version });
  assert.deepEqual(restored.clips, edit.clips);
  assert.equal(restored.text, edit.text);
  assert.equal(tasks.books.history(tasks.books.find(studyKey(scope))!, first.id).length, 4);
});

test("resume skips completed image batches and a cancelled model call cannot publish a draft", async (t) => {
  const { tasks, inputs, reply, open } = fixture(t, 7, [1, 2, 3, 4, 5, 6, 7]);
  let started!: () => void;
  const waiting = new Promise<void>((r) => {
    started = r;
  });
  reply(async (input) => {
    if (inputs.length === 1) return { text: "## 图示 [1-6]\n第一段" };
    if (inputs.length === 2) {
      started();
      await new Promise<void>((_, fail) =>
        input.signal.addEventListener("abort", () => fail(input.signal.reason)),
      );
    }
    return { text: "## 图示 [7]\n第二段" };
  });
  tasks.start(scope, options);
  await waiting;
  const p = tasks.view(scope).progress!;
  assert.equal(p.completed, 6);
  tasks.action(scope, p.id, "stop");
  await turn();
  assert.equal(tasks.view(scope).progress?.state, "paused");
  assert.equal(tasks.view(scope).preview.length, 1);
  tasks.close();
  const next = open();
  next.action(scope, p.id, "continue");
  await turn();
  assert.equal(inputs.length, 3);
  assert.doesNotMatch(inputs[2], /读取材料1/);
  assert.equal(next.view(scope).parts[0].text, "第一段\n\n第二段");
  assert.equal(next.view(scope).progress, undefined);
  next.close();
});

test("missing pages are explicit and only gaps are re-read with a vision model", async (t) => {
  const { tasks, inputs, reply } = fixture(t, 3, [2]);
  reply(async (input) => {
    if (inputs.length === 1) return { text: "## 文字 [1,3]\n传输\n待读[2]" };
    assert.deepEqual(input.images, [2]);
    return { text: "## 图表 [2]\n示意图" };
  });
  tasks.start(scope, { ...options, settings: { model: "plain" } });
  await turn();
  const p = tasks.view(scope).progress!;
  assert.equal(p.state, "partial");
  assert.equal(p.completed, 2);
  tasks.action(scope, p.id, "continue", undefined, options.settings);
  await turn();
  assert.equal(tasks.view(scope).parts.length, 2);
  assert.doesNotMatch(inputs[1], /读取材料[13]/);
});
test("conflicting lines remain personal by default, clean patches still merge", () => {
  const base = { title: "一", text: "A\nB\nC", pages: [1] };
  const result = mergeStudy(base, { ...base, text: "我改的A\nB\nC" }, { ...base, text: "AI改的A\nB\n新C" });
  assert.equal(result.conflict, true);
  assert.equal(result.merged.text, "我改的A\nB\n新C");
});
test("an ambiguous timeout does not resubmit a potentially billable request", async (t) => {
  const { tasks, reply, inputs } = fixture(t);
  reply(async (input) => {
    input.activity("发送材料");
    throw Error("connection timeout");
  });
  tasks.start(scope, options);
  await turn();
  assert.equal(inputs.length, 1);
  const p = tasks.view(scope).progress!;
  assert.equal(p.state, "failed");
  assert.match(p.message, /未确认/);
  tasks.action(scope, p.id, "discard");
  assert.equal(tasks.view(scope).progress, undefined);
});
test("a partial book can be saved and supplemented without regenerating existing sections", async (t) => {
  const { tasks, reply, inputs } = fixture(t);
  reply(async () => ({ text: "## A [1,2]\n这两页的内容\n待读[3]" }));
  tasks.start(scope, options);
  await turn();
  tasks.action(scope, tasks.view(scope).progress!.id, "keep");
  const first = tasks.view(scope).parts[0];
  assert.deepEqual(tasks.view(scope).missing, [3]);
  reply(async () => ({ text: "## B [3]\n补读内容" }));
  tasks.start(scope, { ...options, supplement: true });
  await turn();
  assert.doesNotMatch(inputs[1], /读取材料[12]/);
  const view = tasks.view(scope);
  assert.equal(view.parts[0].version, first.version);
  assert.equal(view.parts.length, 2);
  assert.deepEqual(view.missing, []);
});
test("deduplicated pages stay traceable, off-range references and incomplete math are rejected", (t) => {
  const { pages } = fixture(t);
  const [batch] = studyBatches(
    pages,
    new Map([
      [1, "相同"],
      [2, "不同"],
      [3, "相同"],
    ]),
    {},
  );
  assert.equal(batch.slices[2].alias, 1);
  assert.equal(splitStudyBatch(batch)![1].slices[1].alias, undefined);
  assert.throws(() => parseStudy("## 标题 [99]\n正文", batch.slices), /范围/);
  assert.throws(() => parseStudy("## 标题 [1]\n$$x", batch.slices), /不完整/);
  assert.deepEqual(parseStudy("## 标题 [1]\n正文", batch.slices).missing, [2]);
});

test("acceptance is atomic and pending sections survive restart, archiving, reopening and rollback", async (t) => {
  const { tasks, store, open, inputs, reply } = fixture(t);
  tasks.start(scope, options);
  await turn();
  const original = tasks.view(scope);
  reply(async ({ prompt }) => ({
    text: prompt.includes("本次仅修订小节「§1.2") ? "## §1.2 电路交换 [2,3]\n新二" : "## §1.1 协议 [1]\n新一",
  }));
  tasks.start(scope, { ...options, request: "按考频整理", sections: original.parts.map((p) => p.id) });
  await turn();
  const review = tasks.view(scope),
    id = review.progress!.id;
  assert.equal(review.progress?.state,"review");
  assert.equal(review.proposals.length,2);
  const choices = review.proposals.map(({ id, version }) => ({ id, version, choice: "merge" as const }));
  assert.throws(
    () => tasks.action(scope, id, "accept", [choices[0], { ...choices[1], version: "stale" }]),
    /新版本/,
  );
  assert.equal(tasks.view(scope).snapshot, original.snapshot);
  assert.throws(() => tasks.action(scope, id, "accept", [choices[0], choices[0]]));
  tasks.action(scope, id, "accept", [choices[1]]);
  tasks.close();
  const next = open(),
    view = () => next.view(scope);
  assert.equal(view().proposals.length, 1);
  assert.equal(view().progress?.accepted, 1);
  assert.equal(view().proposals[0].id, choices[0].id);
  assert.equal(view().parts[1].text, "新二");
  assert.equal(view().parts[0].version, original.parts[0].version);
  assert.throws(() => next.action(scope, id, "accept", [choices[1]]));
  next.action(scope, id, "archive");
  assert.equal(view().archives?.[0].count, 1);
  assert.equal(view().progress, undefined);
  assert.throws(() => next.reopen({ documentId: "b".repeat(64) }, id));
  next.reopen(scope, id);
  assert.equal(view().proposals[0].suggested.text, "新一");
  next.action(scope, view().progress!.id, "accept", [choices[0]]);
  assert.equal(view().request, "按考频整理");
  const adopted = view().snapshot!;
  const book = next.books.find(studyKey(scope))!;
  assert.equal(next.books.versions(book).length, 3);
  assert.throws(() => next.books.restoreBook(scope, original.snapshot!, adopted));
  next.books.restoreBook(scope, adopted, original.snapshot!);
  assert.deepEqual(
    view().parts.map((p) => p.text),
    original.parts.map((p) => p.text),
  );
  next.books.restoreBook(scope, view().snapshot!, adopted);
  assert.deepEqual(
    view().parts.map((p) => p.text),
    ["新一", "新二"],
  );
  assert.equal(store.all("studyArchive").length, 0);
  assert.equal(inputs.length, 3);
  next.close();
});
test("notes scale detail by importance and omit unsupported frequency for new and revised sections", () => {
  const batch = { slices: [{ page: 1, start: 0, end: 4 }] };
  const texts = new Map([[1, "滑动窗口"]]);
  const fresh = studyPrompt(batch, texts, "");
  const request = "题型是计算题，保留关键步骤，标明考频";
  const revised = studyPrompt(batch, texts, request, "§2.5 窗口", undefined, "本批课件目录");
  for (const prompt of [fresh, revised]) {
    assert.match(prompt, /五星.*关键推导.*四星.*三星/);
    assert.match(prompt, /一、二星.*简洁定义.*短表/);
    assert.match(prompt, /课件顺序.*术语.*定义.*例题放在对应知识点后.*例【卷名 - 题号】/);
    assert.match(prompt, /明确不考.*精简.*后续必需/);
    assert.match(prompt, /只按课件重点.*省去考频/);
    assert.match(prompt, /只有题型或统计不足时只标星级/);
    assert.doesNotMatch(prompt, /考频待核对|课程总览试题索引/);
  }
  assert.ok(revised.includes(request));
  assert.match(revised, /仅修订小节「§2.5 窗口」/);
});

test("published exam questions are scoped to selected papers, counted once per paper and matched to the batch", async (t) => {
  const { tasks, store, inputs } = fixture(t);
  const deck = { ...scope, courseId: "course" };
  const ids = [scope.documentId, "p1", "p2", "p3", "p4", "p5"];
  const course = {
    id: deck.courseId,
    knowledgeRevisionId: "guide",
    documentIds: ids,
    selectedDocumentIds: ids.slice(0, -1),
  };
  store.put("course", course);
  for (const id of ids.slice(1)) store.put("document", { id, name: "试卷" + id, pages: 2 });
  const q = (id: string, questionId: string, topic: string, kind = "exam") => ({
    documentId: id,
    questionId,
    topics: [topic],
    kind,
    sourceIds: ["src" + id],
  });
  const guide = {
    id: "guide",
    courseId: "course",
    state: "completed",
    documentIds: ids,
    frameworkSources: ids.slice(1).map((id) => ({ id: "src" + id, documentId: id, page: 2 })),
    questions: [
      q("p1", "1", "回退N步协议（GBN）"),
      { ...q("p1", "2", "GBN"), points: null, scoreGroup: { questionId: "大题", points: 12 } },
      { ...q("p2", "3", "GBN"), type: "推理题", points: 4, task: "根据累计确认推导窗口下界" },
      q("p3", "1", "其他主题"),
      q("p4", "4", "GBN", "exercise"),
      q("p5", "1", "GBN"),
    ],
  };
  store.put("knowledge", guide);
  const index = examIndex(store, deck)!;
  assert.equal(index.questions, 4);
  assert.equal(index.papers, 3);
  const matches = examMatches(index, "回退N步协议 GBN");
  assert.equal(matches[0].papers, 2);
  assert.equal(matches[0].sources.length, 3);
  assert.equal(examMatches(index, "XGBN").length, 0);
  store.page(scope.documentId, 1, "GBN 协议");
  tasks.start(deck, { ...options, request: "", independent: true });
  await turn();
  assert.match(inputs[0], /共 3 份，4 条/);
  assert.match(inputs[0], /其他主题/);
  assert.match(inputs[0], /每卷填一个.*确认全卷未考才填 0/);
  assert.match(inputs[0], /推理题 · 4 分 · 根据累计确认推导窗口下界/);
  assert.match(inputs[0], /常考、高分.*低频次要项略记/);
  assert.match(inputs[0], /直接设问或解题必用/);
  assert.match(inputs[0], /考频 x\/y.*同卷只计一次/);
  assert.doesNotMatch(inputs[0], /试卷p4|试卷p5|12 分|考频待核对/);
  store.put("course", { ...course, knowledgeStale: true });
  assert.equal(examIndex(store, deck), undefined);
  assert.equal(examIndex(store, scope), undefined);
});

function examFixture(t: TestContext) {
  const f = fixture(t, 1);
  const { store } = f;
  const deck = { ...scope, courseId: "course" };
  const ids = ["paper-a", "paper-b", "paper-c"];
  const documents = [deck.documentId, ...ids];
  const course = {
    id: deck.courseId,
    documentIds: documents,
    selectedDocumentIds: documents,
    knowledgeRevisionId: "guide",
  };
  store.put("course", course);
  store.page(deck.documentId, 1, "域名解析服务（DNS）");
  for (const id of ids) {
    store.put("document", { id, name: id + ".pdf", pages: 2 });
    store.page(id, 1, "原题文字 " + id);
    store.page(id, 2, "");
  }
  const q = (documentId: string, questionId: string, topic: string, task = "") => ({
    kind: "exam",
    documentId,
    questionId,
    topics: [topic],
    task,
    sourceIds: [documentId],
  });
  store.put("knowledge", {
    id: "guide",
    courseId: course.id,
    state: "completed",
    documentIds: documents,
    frameworkSources: [
      ...ids.map((id) => ({ id, documentId: id, page: 1 })),
      { id: "deleted", documentId: ids[0], page: 1, deleted: true },
      { id: "bad", documentId: ids[0], page: 3 },
    ],
    questions: [
      q(ids[0], "二(1)", "DNS域名解析"),
      q(ids[0], "二(2)", "DNS域名解析"),
      q(ids[1], "八", "访问网页", "列出包括 DNS 在内的协议"),
      q(ids[2], "一", "TCP连接建立"),
      { ...q(ids[0], "无效", "DNS"), sourceIds: ["bad", "deleted", ids[2]] },
    ],
  });
  return { ...f, deck, course };
}

test("exam tools search beyond the batch, read selected originals and only count supported distinct papers", async (t) => {
  const { store, deck, course } = examFixture(t);
  const index = examIndex(store, deck)!;
  assert.equal(index.questions, 4);
  assert.equal(examMatches(index, "域名解析服务（DNS）")[0].topic, "DNS域名解析");
  assert.equal(examMatches(index, "TCP 连接的建立")[0].topic, "TCP连接建立");
  let pages = 0;
  const reader = new StudyExamReader(
    store,
    course.id,
    index,
    (_msg, seen) => {
      pages = seen.size;
    },
    async (id, page) => id + "/" + page,
  );
  const prompt = reader.evidence("域名解析服务（DNS）", true);
  assert.match(prompt, /Q1/);
  assert.match(prompt, /Q3.*访问网页/);
  assert.match(prompt, /P3 paper-c/);
  assert.equal(reader.format("★★★☆☆〔考题:Q3〕"), undefined);
  const call = (name: string, args: Record<string, unknown>) =>
    reader.call(name, args, "test", new AbortController().signal);
  const hits = JSON.parse((await call("search_exam_questions", { terms: ["DNS"] })).text);
  assert.equal(hits.总数, 3);
  assert.match(hits.题目[2].at(-1), /列出包括 DNS/);
  assert.equal(pages, 0);
  assert.equal(reader.format("★★★★☆ 〔考题：Q1，Q3，0〕"), "★★★★☆　考频 2/3（paper-a 二(1)；paper-b 八）");
  assert.equal(reader.format("★☆☆☆☆ 〔考题:0,0,0〕"), "★☆☆☆☆　考频 0/3");
  for (const raw of ["Q1,Q999,0", "Q1,Q2,Q3", "0,Q1,0", "Q1,,0", "0,0", "Q1,Q3,?", "0,0,0,0"])
    assert.equal(reader.format("★★★★☆〔考题:" + raw + "〕"), undefined);
  assert.equal(reader.format("★★★★☆ 考频 3/3"), undefined);
  assert.equal(reader.format("★★★★☆"), undefined);
  const original = await call("read_exam_pages", { pages: ["P2:1", "P2:1", "P1:2"] });
  assert.match(original.text, /原题文字 paper-b/);
  assert.deepEqual(JSON.parse(original.text)[0].题号, { Q3: "八" });
  assert.equal(pages, 1);
  const scan = await call("read_exam_pages", { pages: ["P1:2"], images: true });
  assert.deepEqual(scan.images, ["paper-a/2"]);
  assert.equal(pages, 2);
  for (const key of ["P2:3", "P4:1", "P0:2", deck.documentId + ":1"])
    await assert.rejects(call("read_exam_pages", { pages: [key] }));
  reader.evidence("另一个主题", true);
  assert.equal(reader.format("〔考题:Q3〕"), undefined);
  store.put("course", { ...course, selectedDocumentIds: [deck.documentId] });
  await assert.rejects(call("read_exam_pages", { pages: ["P1:1"] }), /试卷范围/);
  await assert.rejects(call("search_exam_questions", { terms: ["DNS"] }), /试卷范围/);
});

test("compound labels and equivalent acronyms supply cross-paper candidates, including without tools", (t) => {
  const { store, deck, course } = examFixture(t);
  const guide = store.get<{ id: string; questions: { topics: string[] }[] }>("knowledge", "guide")!;
  guide.questions[0].topics = ["以太网交换机"];
  guide.questions[1].topics = ["非持久HTTP"];
  guide.questions[2].topics = ["以太网交换机自学习"];
  guide.questions[3].topics = ["非持续HTTP"];
  store.put("knowledge", guide);
  const reader = new StudyExamReader(store, course.id, examIndex(store, deck)!, () => {});
  const evidence = reader.evidence("以太网交换机互联 以太网交换机转发 HTTP 连接方式", false);
  assert.doesNotMatch(evidence, /read_exam_pages|search_exam_questions/);
  assert.match(reader.format("★★★☆☆ 〔考题:Q1,Q3,0〕")!, /考频 2\/3/);
  assert.match(reader.format("★★★☆☆ 〔考题:Q2,0,Q4〕")!, /考频 2\/3/);
});

for (const independent of [true, false]) {
  test("exam access and saved frequencies with independent=" + independent, async (t) => {
    const { store, tasks, reply, deck, inputs } = examFixture(t);
    if (!independent) chat(store, "current", 1, { courseId: deck.courseId });
    let names: string[] = [];
    reply(async ({ study, signal }) => {
      const worker: AIWorker = {
        thread: async () => "thread",
        run: async () => {
          throw Error("unexpected model call");
        },
        shutdown: async () => {},
      };
      let broker: ToolBroker | undefined;
      await study!.session.open(
        (b) => {
          broker = b;
          return worker;
        },
        "m",
        false,
        true,
        signal,
      );
      names = broker!.specs.map((s) => s.name);
      await broker!.call("read_exam_pages", { pages: ["P2:1"] }, "test", signal);
      return { text: "## 解析 [1]\n### 一、DNS\n★★★★☆ 〔考题:Q1,Q3,0〕\n域名解析" };
    });
    tasks.start(deck, { ...options, independent, settings: { model: "demo", agentTools: true } });
    await turn();
    assert.deepEqual(names, [
      ...(independent ? [] : ["read_pages"]),
      "search_exam_questions",
      "read_exam_pages",
    ]);
    assert.match(inputs[0], /search_exam_questions.*read_exam_pages/);
    const view = tasks.view(deck);
    assert.deepEqual(view.examUse, { papers: 3, pages: 1, topics: 1 });
    assert.match(view.parts[0].text, /考频 2\/3/);
    assert.doesNotMatch(view.parts[0].text, /〔考题/);
  });
}

test("only missing topics are corrected, with explicit zeroes and no replay on resume", async (t) => {
  const { tasks, deck, reply, inputs, open } = examFixture(t);
  reply(async ({ images }) => {
    if (inputs.length === 1)
      return {
        text: "## 解析 [1]\n### 一、DNS\n★★★★★ 〔考题:Q1,Q3,0〕\n保留原稿\n\n### 二、缓存\n★★★☆☆\n冗长示例",
      };
    assert.deepEqual(images, []);
    return {
      text:
        "## 补核1 [1]\n### 二、缓存\n★☆☆☆☆ 〔考题:" +
        (inputs.length === 2 ? "0,0" : "0,0,0") +
        "〕\n精简定义",
    };
  });
  tasks.start(deck, options);
  await turn();
  const paused = tasks.view(deck);
  assert.equal(paused.progress?.state, "failed");
  assert.match(paused.progress!.message, /1 个知识点/);
  assert.equal(paused.parts.length, 0);
  assert.equal(inputs.length, 2);
  tasks.close();
  const resumed = open();
  resumed.action(deck, paused.progress!.id, "continue");
  await turn();
  assert.equal(inputs.length, 3);
  for (const p of inputs.slice(1)) {
    assert.doesNotMatch(p, /保留原稿/);
    assert.match(p, /冗长示例/);
  }
  const view = resumed.view(deck);
  assert.equal(view.examUse?.topics, 2);
  assert.match(view.parts[0].text, /★★★★★　考频 2\/3.*\n保留原稿/);
  assert.match(view.parts[0].text, /★☆☆☆☆　考频 0\/3\n精简定义/);
  assert.doesNotMatch(view.parts[0].text, /冗长示例|〔考题/);
  resumed.close();
});

test("question scope is checked again before publishing a draft", async (t) => {
  const { tasks, store, deck, course, reply } = examFixture(t);
  reply(async () => {
    store.put("course", { ...course, knowledgeStale: true });
    return { text: "## 解析 [1]\n### 一、DNS\n★☆☆☆☆ 〔考题:0,0,0〕\n域名解析" };
  });
  tasks.start(deck, options);
  await turn();
  assert.match(tasks.view(deck).progress!.message, /试卷范围/);
  assert.deepEqual(tasks.view(deck).parts, []);
});

test("an incomplete paper blocks zero counts, and shortened questions keep whole numbers", (t) => {
  const { store, deck, course } = examFixture(t);
  const guide = store.get<{ id: string; questions: { task: string }[] }>("knowledge", "guide")!;
  guide.questions[0].task = "背景".repeat(100) + "700" + "字".repeat(159);
  store.put("knowledge", guide);
  const reader = () => new StudyExamReader(store, course.id, examIndex(store, deck)!, () => {});
  assert.match(reader().evidence("", true), /…700字/);
  store.put("knowledge", { ...guide, coverage: [{ documentId: "paper-b", indexed: 1, total: 2 }] });
  assert.throws(() => reader().evidence("", true), /索引不完整/);
});

test("turning off the question index also disables the original paper reader", async (t) => {
  const { tasks, reply, deck, inputs } = examFixture(t);
  let used = false;
  reply(async ({ study }) => {
    used = !!study;
    return { text: "## 解析 [1]\n域名解析" };
  });
  tasks.start(deck, {
    ...options,
    useExams: false,
    independent: true,
    settings: { model: "demo", agentTools: true },
  });
  await turn();
  assert.equal(used, false);
  assert.doesNotMatch(inputs[0], /试题索引|exam_pages|考题:/);
  assert.equal(tasks.view(deck).examUse, undefined);
});
