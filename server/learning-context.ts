import { learningHistory } from "./learning-background.ts";
import type { Store } from "./store.ts";
import type { Course, KnowledgeRevision, KnowledgeSnapshot, LearningNote, KnowledgeReadSession } from "../shared/types.ts";
import { chapterName, chapterResults, noteInDocument } from "../shared/learning.ts";
import { citedSources } from "../shared/chat.ts";
import { sameSources } from "./knowledge-sessions.ts";

export function captureKnowledge(store: Store, courseId: string | undefined, documentIds: string[]): KnowledgeSnapshot {
  const course = courseId ? store.get<Course>("course", courseId) : undefined;
  const allowed = documentIds.filter(id => !!store.document(id));
  const revisions = store.all<KnowledgeRevision>("knowledge").filter(r => r.courseId === courseId && !!courseId && (!r.courseSessionId || sameSources(r.courseDocumentIds || r.documentIds, allowed)));
  const results = chapterResults(revisions, allowed);
  const snapshot: KnowledgeSnapshot = { capturedAt: new Date().toISOString(), summary: "", chapters: [], sources: [], completed: 0, total: allowed.reduce((n, id) => n + store.document(id)!.pages, 0) };
  const nodes = store.all<KnowledgeReadSession>("knowledgeSession").filter(s => s.courseId === (courseId || "") && s.level);
  const current = course?.knowledgeRevisionId ? store.get<KnowledgeRevision>("knowledge", course.knowledgeRevisionId) : undefined;
  const scope = course?.selectedDocumentIds || allowed;
  const guide = current?.kind === "guide" && current.state === "completed" && sameSources(current.documentIds, scope) && allowed.every(id => scope.includes(id)) ? current : undefined;
  if (nodes.length || revisions.some(r => r.kind === "guide")) {
    snapshot.kind = "guide";
    snapshot.summary = guide?.summary || "";
    snapshot.sources = guide?.frameworkSources || [];
    const root = guide?.courseSessionId || nodes.filter(s => s.level === "course" && !s.turns.length && sameSources(s.documentIds, scope)).at(-1)?.id;
    for (const id of allowed) {
      const node = nodes.filter(s => s.level === "document" && s.documentId === id && s.rootSessionId === root && s.checkpoint && s.turns.some(t => t.key === "guide" && t.state === "completed")).sort((a, b) => (a.checkpoint?.createdAt || a.createdAt).localeCompare(b.checkpoint?.createdAt || b.createdAt)).at(-1);
      if (!node?.checkpoint) continue;
      const history = learningHistory(store, node.checkpoint);
      const summaries: string[] = [];
      let seed: typeof node.checkpoint | undefined = node.checkpoint;
      const seen = new Set<string>();
      while (seed && !seen.has(seed.sessionId)) {
        seen.add(seed.sessionId);
        const part: KnowledgeReadSession | undefined = store.get("knowledgeSession", seed.sessionId);
        if (!part || part.level !== "document") break;
        summaries.unshift(part.turns.slice(0, seed.through).filter(t => t.state === "completed").map(t => t.answer).join("\n\n"));
        seed = part.parent;
      }
      snapshot.chapters.push({ documentId: id, title: chapterName(course, store.document(id)!), summary: summaries.join("\n\n") });
      snapshot.sources.push(...history.flatMap(t => t.sources));
    }
    snapshot.sources = [...new Map(snapshot.sources.filter(s => allowed.includes(s.documentId) && !s.deleted).map(s => [s.id, { ...s, text: s.text }])).values()];
    return snapshot;
  }
  for (const id of allowed) {
    const result = results.get(id);
    if (!result) continue;
    const { chapter, revision } = result;
    const pages = revision.pages.filter(p => p.documentId === id && p.state === "completed");
    snapshot.completed += chapter.summaryCompleted ?? chapter.completed ?? pages.length;
    snapshot.chapters.push({ documentId: id, title: chapterName(course, store.document(id)!), summary: chapter.summary });
    snapshot.sources.push(...(chapter.sources || pages.flatMap(p => p.sources)));
  }
  const summary = revisions.filter(r => r.summary && r.documentIds.every(id => allowed.includes(id))).sort((a, b) => (a.summaryUpdatedAt || a.createdAt).localeCompare(b.summaryUpdatedAt || b.createdAt)).at(-1);
  if (summary) {
    snapshot.summary = summary.summary;
    snapshot.sources.push(...summary.pages.flatMap(p => p.sources), ...(summary.overviewChapters || summary.chapters).flatMap(c => c.sources || []));
  }
  const text = snapshot.summary + snapshot.chapters.map(c => c.summary).join("\n");
  snapshot.sources = citedSources(text, new Map(snapshot.sources.filter(s => allowed.includes(s.documentId) && !s.deleted).map(s => [s.id, { ...s, text: s.text }])));
  return snapshot;
}

export function captureNotes(store: Store, courseId: string | undefined, documentIds: string[]) {
  return store.all<LearningNote>("note").filter(n => !n.deletedAt && (courseId ? n.courseId === courseId : !n.courseId && documentIds.some(id => noteInDocument(n, id))) && (!n.documentId || documentIds.includes(n.documentId)) && n.sources.every(s => documentIds.includes(s.documentId) && !s.deleted));
}

export function knowledgeText(snapshot: KnowledgeSnapshot | undefined) {
  if (!snapshot || (!snapshot.summary && !snapshot.chapters.length)) return "";
  return JSON.stringify({ note: snapshot.kind === "guide" ? "全局导读与课件共享背景，非原文，不代表逐页精读。" : "已整理部分的 AI 摘要，非原文；未整理内容不代表已经阅读。", ...(snapshot.kind === "guide" ? {} : { coverage: `${snapshot.completed}/${snapshot.total} 页` }), summary: snapshot.summary, chapters: snapshot.chapters });
}
