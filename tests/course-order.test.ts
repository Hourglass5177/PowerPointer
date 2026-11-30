import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.ts";
import { CourseService } from "../server/courses.ts";
import type { ImportManager } from "../server/imports.ts";
import type { Document, KnowledgeRevision } from "../shared/types.ts";

test("异步导入按文件编号排序，手动顺序持久化且不改变问答来源或总览状态", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "course-order-")), store = new Store(dir);
  const courses = new CourseService(store, {} as ImportManager, () => {});
  try {
    const docs = ["01-2-Languages.ppt", "10-Example.pdf", "2-DFA.pdf", "00-Introduction.ppt", "01-1-引言.pptx"].map((name, i) => ({ id: String(i + 1).repeat(64), name, pages: 1, indexedPages: 1, indexStatus: "ready", page: 1, rotation: 0, zoom: 1, createdAt: "2026-11-18" }) as Document);
    docs.forEach(d => store.put("document", d));
    const course = courses.create("计算理论", docs.slice(0, 3).map(d => d.id));
    assert.equal(course.documentOrder, "filename");
    courses.save({ ...course, files: docs.map(d => ({ path: d.name, hash: d.id, selected: true, size: 1, modifiedAt: 1 })) });
    courses.imported(docs[4]); courses.imported(docs[3]);
    const ordered = courses.get(course.id);
    assert.deepEqual(ordered.documentIds.map(id => store.document(id)!.name), ["00-Introduction.ppt", "01-1-引言.pptx", "01-2-Languages.ppt", "2-DFA.pdf", "10-Example.pdf"]);
    const selected = ordered.documentIds.filter(id => id !== docs[1].id);
    courses.patch(course.id, { selectedDocumentIds: selected });
    store.put<KnowledgeRevision>("knowledge", { id: "guide", kind: "guide", courseId: course.id, documentIds: selected, state: "completed", pages: [], chapters: [], total: 4, summary: "已有导读", createdAt: "2026-11-18", settings: {} });
    courses.save({ ...courses.get(course.id), knowledgeRevisionId: "guide", knowledgeStale: false });
    const custom = [...ordered.documentIds].reverse();
    const moved = courses.patch(course.id, { documentIds: custom });
    assert.equal(moved.documentOrder, "manual"); assert.deepEqual(moved.documentIds, custom);
    assert.deepEqual(moved.selectedDocumentIds, custom.filter(id => selected.includes(id)));
    assert.equal(moved.knowledgeStale, false);
    courses.imported(docs[0]);
    assert.deepEqual(store.get<typeof moved>("course", course.id)!.documentIds, custom);
    const restored = courses.patch(course.id, { documentOrder: "filename" });
    assert.equal(restored.documentIds[0], docs[3].id); assert.equal(restored.selectedDocumentIds.length, selected.length);
  } finally { courses.close(); store.close(); assert.ok(path.resolve(dir).startsWith(path.join(os.tmpdir(), "course-order-"))); rmSync(dir, { recursive: true, force: true }); }
});
