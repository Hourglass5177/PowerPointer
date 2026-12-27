import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { conversationHistory } from "../server/history.ts";
import { Store } from "../server/store.ts";

test("历史按实际提问所在课件汇总，保留最后页码、已删除来源和搜索结果", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pointer-history-"));
  const store = new Store(dir);
  t.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.put("course", { id: "os", name: "操作系统", displayNames: { b: "内存管理" } });
  store.put("document", { id: "b", name: "chapter_2.pdf" });
  store.put("deletedDocument", { id: "a", name: "第一章.pdf" });
  const chat = { id: "one", courseId: "os", documentId: "a", createdAt: "2026-12-20", title: "进程" };
  store.put("conversation", chat);
  store.put("conversation", { ...chat, id: "empty" });
  store.put("conversation", { ...chat, id: "guide", kind: "guide" });
  for (const [index, documentId] of ["a", "b", "b"].entries()) {
    store.put("turn", {
      id: String(index), conversationId: chat.id, question: "如何理解", answer: "原理".repeat(100) + "地址映射",
      snapshot: { documentId, page: index + 5, documentIds: ["a", "b", "unrelated"] },
    });
  }
  store.put("turn", { id: "intro", conversationId: "guide", snapshot: { documentId: "b", page: 1 } });
  const all = conversationHistory(store);
  assert.equal(all.length, 1);
  assert.equal(all[0].turnCount, 3);
  assert.equal(all[0].matchText, undefined);
  assert.deepEqual(all[0].documents, [
    { id: "b", name: "chapter_2.pdf", page: 7 },
    { id: "a", name: "第一章.pdf", page: 5 },
  ]);
  for (const q of ["内存管理", "CHAPTER", "进程", "第一章", "操作系统", "如何理解"])
    assert.equal(conversationHistory(store, "os", "b", q)[0]?.id, chat.id);
  assert.match(conversationHistory(store, "", "", "地址映射")[0].matchText!, /地址映射/);
  assert.equal(conversationHistory(store, "", "unrelated").length, 0);
  assert.equal(conversationHistory(store, "other").length, 0);
});
