import type { Store } from "./store.ts";
import type { Conversation, Course, Document } from "../shared/types.ts";
import type { HistoryEntry, HistoryDocument } from "../shared/history.ts";

// The question's open document can change within a course chat. Context sources
// include background materials and would incorrectly label them all as visited.
export function conversationHistory(store: Store, courseId = "", documentId = "", query = "") {
  const names = new Map<string, string>();
  for (const kind of ["deletedDocument", "document"]) {
    for (const d of store.all<Document>(kind)) names.set(d.id, d.name);
  }
  const courses = new Map(store.all<Course>("course").map((c) => [c.id, c]));
  const q = query.trim().toLocaleLowerCase();
  const turns = store.db.prepare(`
    SELECT json_extract(body, '$.snapshot.documentId') AS documentId,
           json_extract(body, '$.snapshot.page') AS page
           ${q ? ", json_extract(body, '$.question') AS question, json_extract(body, '$.answer') AS answer" : ""}
    FROM records WHERE kind='turn' AND json_extract(body,'$.conversationId')=? ORDER BY rowid DESC
  `);
  const entries: HistoryEntry[] = [];
  for (const c of store.all<Conversation>("conversation")) {
    if (c.kind === "guide" || (courseId && c.courseId !== courseId)) continue;
    const course = c.courseId ? courses.get(c.courseId) : undefined;
    const docs = new Map<string, HistoryDocument>();
    let turnCount = 0;
    let matchText: string | undefined;
    for (const row of turns.iterate(c.id)) {
      turnCount++;
      const id = String(row.documentId || c.documentId);
      if (!docs.has(id)) {
        const name = names.get(id) || (id === c.documentId && c.documentName) || "未命名课件";
        docs.set(id, { id, name, page: Number(row.page) > 0 ? Number(row.page) : undefined });
      }
      if (q && !matchText) {
        for (const part of [row.question, row.answer]) {
          if (typeof part !== "string") continue;
          const index = part.toLocaleLowerCase().indexOf(q);
          if (index < 0) continue;
          const start = Math.max(0, index - 28);
          matchText = (start ? "…" : "") + part.slice(start, start + 140).replace(/\s+/g, " ");
          break;
        }
      }
    }
    if (!turnCount || (documentId && !docs.has(documentId))) continue;
    const documents = [...docs.values()];
    if (
      q &&
      !matchText &&
      ![c.title, course?.name, ...documents.flatMap((d) => [d.name, course?.displayNames?.[d.id]])].some((name) =>
        name?.toLocaleLowerCase().includes(q),
      )
    )
      continue;
    const { id, title, createdAt, updatedAt, archived, pinned, parentConversationId, documentName } = c;
    entries.push({
      id,
      title,
      createdAt,
      updatedAt,
      archived,
      pinned,
      parentConversationId,
      documentName,
      courseId: c.courseId,
      documentId: c.documentId,
      documents,
      turnCount,
      matchText,
    });
  }
  return entries.sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
}
