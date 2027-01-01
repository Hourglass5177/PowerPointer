import test from "node:test";
import assert from "node:assert/strict";
import type { Turn } from "../shared/types.ts";
import { readingBlocks, readingFrames, readingPreview } from "../src/readingStream.ts";
import { ReadingTurns } from "../src/readingTurns.ts";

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
