import test from "node:test";
import assert from "node:assert/strict";
import type { Turn } from "../shared/types.ts";
import { readingBlocks, readingFrames, readingPreview } from "../src/readingStream.ts";
import { ReadingTurns } from "../src/readingTurns.ts";
import { applyChanges, differences } from "../shared/live-delta.ts";

test("发送中立即显示首问，旧快照、重复点击、迟到的请求结果均不会重复或撤回消息", () => {
  const store = new ReadingTurns(), closed = new Set<string>();
  const request = { question: "为什么？", requestId: "one" };
  const turn = { ...request, id: "turn", readingSessionId: "a", answer: "", snapshot: { sources: [] } } as unknown as Turn;
  assert.ok(store.stage("a", request));
  assert.ok(!store.stage("a", request));
  store.replace([], closed);
  assert.equal(store.get("a").outgoing, request);
  const live = { ...turn, answer: "已开始回答" };
  store.replace([live], closed);
  store.add("a", turn);
  store.fail("a", request.requestId, "迟到的错误");
  assert.equal(store.get("a").outgoing, undefined);
  assert.deepEqual(store.get("a").turns, [live]);

  const next = { ...request, requestId: "two" };
  store.stage("a", next);
  store.replace([live], closed);
  assert.equal(store.get("a").outgoing, next);
  store.fail("a", next.requestId, "超时");
  assert.equal(store.get("a").outgoing?.error, "超时");
  assert.ok(store.stage("a", next));
  store.add("a", { ...turn, id: "second", ...next });
  assert.equal(store.get("a").turns.length, 2);
  assert.equal(store.get("a").outgoing, undefined);
  store.stage("a", { ...request, requestId: "three" });
  store.forget("a");
  store.fail("a", "three", "已关闭");
  assert.equal(store.get("a").outgoing, undefined);
});

test("追问只传新增消息和变化的状态，保留长回答与来源的引用", () => {
  const old = { turns: [{ id: "a", answer: "历史内容".repeat(2000) }, { id: "b", state: "generating", sources: [{}] }] };
  const next = structuredClone(old);
  next.turns[1].state = "completed";
  next.turns.push({ id: "c", answer: "" });
  const changes = differences(old, next);
  assert.ok(!JSON.stringify(changes).includes("历史内容"));
  const result = applyChanges(old, changes);
  assert.deepEqual(result, next);
  assert.equal(result.turns[0], old.turns[0]);
  assert.equal(result.turns[1].sources, old.turns[1].sources);
  assert.equal(old.turns.length, 2);
});

test("分批显示按完整字符推进，追上当前批次后不会继续排队", () => {
  const text = "前文👩‍💻e\u0301中文";
  const frame = readingFrames("前文", text)!;
  assert.equal(frame(0), "前文👩‍💻");
  assert.equal(frame(40), "前文👩‍💻e\u0301");
  assert.equal(frame(140), text);
  assert.equal(readingFrames(frame(40), text + "续写")!(500), text + "续写");
  for (const next of ["更正", "前", "前文", "前文。", "前文" + "字".repeat(500)])
    assert.equal(readingFrames("前文", next), undefined);
});

test("增量渲染保留列表、公式、代码、表格和跨段引用的结构", () => {
  const blocks = [
    "开头\n\n1. 第一项\n\n   补充\n\n2. 第二项",
    "```js\nconst a = 1;\n\nconst b = 2;\n```",
    "$$\nx\n\n+y\n$$",
    "\\[\na\n\n+b\n\\]",
    "|单位|符号|\n|---|---|\n|赫兹|Hz|",
    "末段",
  ];
  assert.deepEqual(readingBlocks(blocks.join("\n\n")), blocks);
  assert.deepEqual(readingBlocks("开头\r\n\r\n下一段"), ["开头", "下一段"]);
  for (const text of ["[资料][1]\n\n[1]: https://example.org", "~~~\n一\n\n二", "$$\nx\n\n+y"])
    assert.deepEqual(readingBlocks(text), [text]);
});

test("流式预览暂缓未闭合公式和链接地址，保留代码和转义", () => {
  for (const math of ["\\(C = ", "\\[\nx + y", "$x^", "$$\nx_1"])
    assert.equal(readingPreview("公式 " + math), "公式 ");
  assert.equal(readingPreview("参见[课件](source:part"), "参见[课件]");
  for (const text of ["完整 $x_1$ 和 \\(y\\)", "`$x` 和 \\$5", "```js\nlet x = '$'", "[课件](source:p1)"])
    assert.equal(readingPreview(text), text);
});

test("文字增量只改变对应解释窗，来源变化、迟到的请求响应和关闭分别处理", () => {
  const store = new ReadingTurns(), closed = new Set<string>();
  const turn = { id: "1", readingSessionId: "a", answer: "", snapshot: { sources: [] } } as unknown as Turn;
  const other = { ...turn, id: "2", readingSessionId: "b" };
  store.replace([turn, other], closed);
  const before = store.get("a"), idle = store.get("b");
  const active = { ...turn, answer: "正文" };
  store.replace([active, other], closed);
  store.add("a", turn);
  assert.equal(store.get("b"), idle);
  assert.notEqual(store.get("a"), before);
  assert.equal(store.get("a").sources, before.sources);
  assert.deepEqual(store.get("a").turns, [active]);
  const source = { id: "s1", page: 3, documentId: "doc", text: "材料" };
  store.replace([{ ...active, toolSources: [source] }, other], closed);
  assert.equal(store.get("a").sources.get("s1"), source);
  store.forget("a");
  closed.add("a");
  store.replace([active, other], closed);
  assert.equal(store.get("a").turns.length, 0);
  assert.equal(store.get("b"), idle);
});
