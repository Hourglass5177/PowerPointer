import type { Store } from "./store.ts";
import type { Course, Source } from "../shared/types.ts";
import { classifyMaterial, materialPurposes, type MaterialContext } from "../shared/materials.ts";

export function materialContext(store: Store, documentId: string, courseId = ""): MaterialContext {
  const doc = store.document(documentId);
  if (!doc) throw Error("资料不存在");
  if (courseId && !store.get<Course>("course", courseId)?.documentIds.includes(documentId)) throw Error("资料不在当前课程中");
  const id = `${courseId || "independent"}:${documentId}`;
  const saved = store.get<MaterialContext>("materialContext", id);
  const text = store.pages(documentId).slice(0, 3).map(p => p.text).join("\n");
  return saved || { id, documentId, courseId, note: "", ...classifyMaterial(doc.name, text), updatedAt: doc.createdAt };
}
export function materialSnapshots(store: Store, ids: string[], courseId = "") { return ids.map(id => materialContext(store, id, courseId)); }
export function sameMaterialNotes(a: MaterialContext[] = [], b: MaterialContext[] = []) {
  return b.every(x => (a.find(y => y.documentId === x.documentId)?.note || "") === x.note);
}
export function confirmMaterialPurpose(store: Store, context: MaterialContext, answer: string, sources: Source[]) {
  const matches = [...answer.matchAll(/<!--\s*material-purpose\s+(\{[^\n]*\})\s*-->/g)];
  for (const match of matches.reverse()) {
    try {
      const value = JSON.parse(match[1]);
      if (!materialPurposes.includes(value.purpose) || typeof value.reason !== "string" || !value.reason.trim() || !Array.isArray(value.sourceIds)) continue;
      const ids = new Set(sources.filter(s => s.documentId === context.documentId && (s.text.trim() || s.image)).map(s => s.id));
      const used = value.sourceIds.filter((id: unknown): id is string => typeof id === "string" && ids.has(id));
      if (!used.length) continue;
      const confirmation = { purpose: value.purpose as MaterialContext["purpose"], reason: `根据已读取正文确认：${value.reason.trim()}`, purposeSourceIds: [...new Set<string>(used)] };
      Object.assign(context, confirmation);
      // A running task keeps its note snapshot; never overwrite a more recent edit.
      const current = materialContext(store, context.documentId, context.courseId);
      if (current.note === context.note) store.put("materialContext", { ...current, ...confirmation });
      return;
    } catch { /* A malformed model annotation leaves the preliminary classification intact. */ }
  }
}
export function saveMaterialNote(store: Store, documentId: string, courseId: string, note: string) {
  const context = materialContext(store, documentId, courseId);
  const next = store.put("materialContext", { ...context, note, updatedAt: new Date().toISOString() });
  if (courseId && context.note !== note) {
    const course = store.get<Course>("course", courseId)!;
    if (course.selectedDocumentIds.includes(documentId)) store.put("course", { ...course, knowledgeStale: true });
  }
  return next;
}
