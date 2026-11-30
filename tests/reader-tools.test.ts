import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.ts";
import { ReadTools } from "../server/reader-tools.ts";
import type { Document } from "../shared/types.ts";

test("整份课件可连续读取超过16次，目录和搜索不消耗读取额度", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "reader-tools-"));
  const store = new Store(dir);
  const doc: Document = { id: "a".repeat(64), name: "36页课件.pdf", pages: 36, indexedPages: 36, indexStatus: "ready", page: 1, rotation: 0, zoom: 1, createdAt: new Date().toISOString() };
  store.put("document", doc);
  for (let page = 1; page <= doc.pages; page++) store.page(doc.id, page, `第${page}页原文 regular expression`);
  const reader = new ReadTools(dir, { documentId: doc.id, page: 1, scope: "full", extraPages: [], textOnly: true });
  try {
    await reader.call("course_outline", {});
    await reader.call("search_course", { query: "regular" });
    const received: number[] = [];
    for (let page = 1; page <= doc.pages; page += 2) {
      const result = await reader.call("read_pages", { pages: [page, page + 1] });
      const data = JSON.parse((result.content[0] as { text: string }).text);
      assert.equal(result.isError, false);
      assert.deepEqual(data.sources.map((s: { text: string }) => s.text), [page, page + 1].map(p => `第${p}页原文 regular expression`));
      received.push(...data.sources.map((s: { page: number }) => s.page));
    }
    assert.deepEqual(received, Array.from({ length: 36 }, (_, i) => i + 1));
    await assert.rejects(() => reader.call("read_pages", { pages: [37] }), /页码超出/);
  } finally {
    reader.close(); store.close();
    assert.ok(path.resolve(dir).startsWith(path.join(os.tmpdir(), "reader-tools-")));
    rmSync(dir, { recursive: true, force: true });
  }
});
