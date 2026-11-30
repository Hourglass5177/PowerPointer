import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { zipSync, strToU8 } from "fflate";
import { fileFormat, ImportManager } from "../server/imports.ts";
import { decodeDocument, collectTextAssets, documentInputHash } from "../server/text-documents.tsx";
import { Store } from "../server/store.ts";
import { scanDirectory } from "../server/courses.ts";
import { openPdf } from "../server/pdf.ts";
import { ReadTools } from "../server/reader-tools.ts";
test("Word格式、文本编码、相对资源更新与越界保护", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "document-import-"));
  try {
    const word = Buffer.from(zipSync({ "[Content_Types].xml": strToU8("application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"), "word/document.xml": strToU8("<w:document/>") }));
    assert.equal(fileFormat(word, "试卷.docx"), "docx"); assert.throws(() => fileFormat(word, "错误.pptx"), /不符/);
    assert.equal(decodeDocument(Buffer.concat([Buffer.from([255, 254]), Buffer.from("中文试卷", "utf16le")])), "中文试卷");
    assert.equal(decodeDocument(Buffer.from([0xd6, 0xd0, 0xce, 0xc4])), "中文"); assert.throws(() => decodeDocument(Buffer.from([0, 1, 2])), /二进制/);
    const bytes = Buffer.from("# 复习\n![图](image.png)\n![远程](https://example.com/p.png)\n![越界](../outside.png)");
    await writeFile(path.join(dir, "review.md"), bytes); await writeFile(path.join(dir, "image.png"), "first");
    const a = await collectTextAssets(bytes, "md", { file: path.join(dir, "review.md"), root: dir });
    assert.equal(Object.keys(a.images).length, 1); assert.equal(a.notices.length, 2);
    const first = (await scanDirectory(dir))[0].hash;
    assert.equal(first, documentInputHash(bytes, a, "md"));
    assert.notEqual(documentInputHash(bytes, a, "md"), documentInputHash(bytes, a, "txt"));
    await writeFile(path.join(dir, "image.png"), "second"); assert.notEqual((await scanDirectory(dir))[0].hash, first);
  } finally { assert.ok(path.resolve(dir).startsWith(path.join(os.tmpdir(), "document-import-"))); await rm(dir, { recursive: true, force: true }); }
});
test("中文Markdown统一转换为可搜索阅读页；批量工具保留范围与容量边界", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "document-import-")), store = new Store(dir);
  const manager = new ImportManager(store, () => {});
  try {
    const markdown = "# 中文复习资料\n\n| 项目 | 说明 |\n|---|---|\n| 公式 | 测试 |\n\n$$x^2 + y^2 = 1$$\n\n" + "段落与中文正文。\n\n".repeat(250);
    const job = await manager.create(Buffer.from(markdown), "复习.md");
    for (let i = 0; i < 300 && ["queued", "processing"].includes(manager.get(job.id).state); i++) await new Promise(r => setTimeout(r, 100));
    const result = manager.get(job.id); assert.equal(result.state, "completed", result.error);
    const doc = store.document(result.documentId!)!; assert.ok(doc.pages > 1); assert.equal(doc.importEngine, "browser");
    const pdf = await openPdf(path.join(dir, "pdfs", doc.id + ".pdf"));
    try { for (let page = 1; page <= pdf.numPages; page++) { const p = await pdf.getPage(page); store.page(doc.id, page, (await p.getTextContent()).items.map((i: any) => i.str || "").join(" ")); } } finally { await pdf.destroy(); }
    assert.match(store.pages(doc.id)[0].text, /中文复习资料/);
    const reader = new ReadTools(dir, { documentId: doc.id, documentIds: [doc.id], page: 1, scope: "full", extraPages: [], textOnly: true });
    try {
      const value = await reader.call("read_materials", { requests: [{ documentId: doc.id, pages: [1, 2] }] });
      const parsed = JSON.parse((value.content[0] as { text: string }).text); assert.equal(parsed.sources.length, 2); assert.equal(parsed.sources[0].coverage, "full");
      await assert.rejects(reader.call("read_materials", { requests: [{ documentId: "f".repeat(64), pages: [1] }] }), /范围/);
      await assert.rejects(reader.call("read_materials", { requests: [{ documentId: doc.id, pages: [doc.pages + 1] }] }), /范围/);
    } finally { reader.close(); }
    assert.deepEqual(await readFile(path.join(dir, "originals", `${doc.id}.md`)), Buffer.from(markdown));
  } finally { manager.close(); store.close(); assert.ok(path.resolve(dir).startsWith(path.join(os.tmpdir(), "document-import-"))); await rm(dir, { recursive: true, force: true }); }
});
