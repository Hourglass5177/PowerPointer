import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { answerMarkdown, plainPreview } from "../shared/markdown.ts";

function renderMath(text: string) {
  return renderToStaticMarkup(createElement(Markdown, {
    children: answerMarkdown(text),
    remarkPlugins: [remarkGfm, remarkMath],
    rehypePlugins: [rehypeKatex],
  }));
}

test("栈底美元符号不会截断公式或吞掉后续正文", () => {
  const input = String.raw`因此栈由 \(Ay\$\) 变为 \(\sigma_i\cdots\sigma_j Bzy\$\)，剩余输入仍从 \(\sigma_i\) 开始。本步只把待处理的 \(A\) 展开。`;
  const html = renderMath(input);
  assert.doesNotMatch(html, /katex-error/);
  assert.equal((html.match(/class="katex"/g) || []).length, 4);
  assert.match(html, /<\/span> 变为 <span class="katex">/);
  assert.match(html, /<\/span>，剩余输入仍从 <span class="katex">/);
  assert.match(html, /<\/span> 展开。<\/p>/);
  assert.equal((html.match(/<mtext>\$<\/mtext>/g) || []).length, 2);
});

test("不同公式定界符保留美元符号、换行和后续中文粗体", () => {
  for (const input of [
    String.raw`\(\$\)`,
    String.raw`$Ay\$$`,
    String.raw`$\$10+\$20$`,
    String.raw`表达式 $$Ay\$$$`,
    "\\[\n\\begin{aligned}A&=\\$\\\\ B&=2\\end{aligned}\n\\]",
    "$$\nA\\$\n$$",
  ]) {
    const html = renderMath(input + "\n\n**注意：**保留正文。");
    assert.doesNotMatch(html, /katex-error/);
    assert.equal((html.match(/class="katex"/g) || []).length, 1, input);
    assert.match(html, /<strong>注意：<\/strong>/);
    assert.match(html, /<mtext>\$<\/mtext>/);
  }
});

test("公式修复不改写代码、普通转义美元或未闭合的流式片段", () => {
  const code = "```tex\n\\(Ay\\$\\)\n$Ay\\$$\n```\n`\\(Ay\\$\\)`";
  assert.equal(answerMarkdown(code), code);
  assert.equal(answerMarkdown("\\(\\text{`price`}\\)"), "$\\text{`price`}$");
  assert.equal(answerMarkdown(String.raw`价格 \$10 和 \$20。`), String.raw`价格 \$10 和 \$20。`);
  assert.equal(answerMarkdown(String.raw`栈为 \(Ay\$`), String.raw`栈为 \(Ay\$`);
  assert.match(renderMath(String.raw`栈为 \(Ay\$\)`), /class="katex"/);
});

test("真实中文回答中的引号和冒号粗体可渲染，代码及公式保留", () => {
  const input =
    "判断标准仍是**“递归返回后是否还有工作”**。**补充说明：**需要前提。";
  const html = renderToStaticMarkup(
    createElement(Markdown, { children: answerMarkdown(input) }),
  );
  assert.match(html, /<strong>“递归返回后是否还有工作”<\/strong>/);
  assert.match(html, /<strong>补充说明：<\/strong>/);
  assert.ok(!html.includes("**"));
  const code =
    '```js\nconst example = "是**“引号”**，\\\\(code\\\\)";\n```\n`**提示：**abc`';
  assert.equal(answerMarkdown(code), code);
  assert.equal(
    answerMarkdown("   ```c\n   return x;\n   ```\n复杂度 \\(O(n)\\)"),
    "   ```c\n   return x;\n   ```\n复杂度 $O(n)$",
  );
  assert.equal(
    answerMarkdown("复杂度 \\(O(n)\\)，\\[x+1\\]"),
    "复杂度 $O(n)$，\n$$\nx+1\n$$\n",
  );
});
test("粗体跨过行内代码时，中文标点两侧仍能正确闭合", () => {
  const input =
    "简记：**`let` 对外给出计算结果，`local` 对外保留声明。**这延续了静态作用域。";
  const html = renderToStaticMarkup(
    createElement(Markdown, { children: answerMarkdown(input) }),
  );
  assert.match(html, /<strong><code>let<\/code>/);
  assert.ok(!html.includes("**"));
  assert.equal(answerMarkdown("`**代码：**不改`"), "`**代码：**不改`");
});

test("笔记预览去掉 Markdown 标记和内部引用，保留可读文字", () => {
  const text = "## 标题\n\n这是**重点**，引用 [课件 · 第1页](source:6b2a9e7e-p1) 和 [外链](https://a.com)。\n\n行内 $f'(x)=2x$\n\n$$\nx^2\n$$\n\n| 列A | 列B |\n|---|---|\n| 1 | 2 |\n\n```js\nconst a = 1;\n```\n\n- 项目 `code`\n> 引文";
  const preview = plainPreview(text);
  assert.equal(preview, "标题 这是重点，引用 课件 · 第1页 和 外链。 行内 f'(x)=2x x^2 列A 列B 1 2 const a = 1; 项目 code 引文");
  assert.ok(!preview.includes("source:"));
  assert.equal(plainPreview("一二三四五", 3), "一二三…");
});
