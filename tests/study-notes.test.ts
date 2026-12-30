import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { setImmediate as turn } from "node:timers/promises";
import type { Document } from "../shared/types.ts";
import { clipToken, mergeStudy, studyKey } from "../shared/study-notes.ts";
import { StudyTasks } from "../server/study-tasks.ts";
import { parseStudy, studyBatches, splitStudyBatch } from "../server/study-content.ts";
import { NotesService } from "../server/notes.ts";
import { Store } from "../server/store.ts";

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
