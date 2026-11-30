import { randomUUID } from "node:crypto";
import type { Store } from "./store.ts";
import type { Conversation, Course, KnowledgeRevision, Turn } from "../shared/types.ts";
import { courseRoot } from "./learning-nodes.ts";
import { materialSnapshots } from "./material-context.ts";

export function conversationGuide(store: Store, conversation: Conversation) {
  const referenced = [...store.turnsOf(conversation.id)].reverse().find(t => t.guideRevisionId)?.guideRevisionId;
  const id = referenced || conversation.guideRevisionId;
  return id ? store.get<KnowledgeRevision>("knowledge", id) : undefined;
}

export function guideSourceContext(store: Store, turn: Turn) {
  const ids = turn.snapshot.documentIds || [turn.snapshot.documentId];
  const base = turn.snapshot.knowledgeRevisionId ? store.get<KnowledgeRevision>("knowledge", turn.snapshot.knowledgeRevisionId) : undefined;
  const materials = materialSnapshots(store, ids, turn.snapshot.courseId);
  return `本轮选定资料目录（目录不代表已读正文）：${JSON.stringify(materials.map(m => ({ id: m.documentId, name: store.document(m.documentId)?.name, purpose: m.purpose, note: m.note })))}
相对正在讨论的总览，新增资料：${JSON.stringify(ids.filter(id => !base?.documentIds.includes(id)))}；移出资料：${JSON.stringify((base?.documentIds || []).filter(id => !ids.includes(id)))}。
${base?.qualityIssues?.length ? `这份草稿已保存，尚未通过审稿；继续修改时从该稿续接，不要重新生成或重读已完成的证据。待修订意见：${JSON.stringify(base.qualityIssues)}` : ""}
资料变化不妨碍继续问答。用户要求增量更新时，优先读取新增资料及相关旧资料，基于当前总览局部修订，保留未受影响的章节和学习安排；删除已移出资料的引用。新增作业须核对原题与官方答案，参考答案不能重复计为新题。改稿必须覆盖本轮全部所选资料的有效引用。`;
}

export function createGuideConversation(store: Store, course: Course, revision?: KnowledgeRevision): Conversation {
  const documentId = revision?.documentIds.find(id => store.document(id)) || course.selectedDocumentIds.find(id => store.document(id));
  if (!documentId) throw Error("请先为课程选择资料");
  const c: Conversation = {
    id: randomUUID(), kind: "guide", courseId: course.id, documentId,
    title: `${course.name} · ${revision?.guide?.preset.name || "课程总览"}`, titleEdited: true,
    guideRevisionId: revision?.id, readingSeed: structuredClone(revision?.checkpoint) || courseRoot(store, course.id, documentId),
    createdAt: new Date().toISOString(),
  };
  if (revision?.summary) {
    const turn = guideTurn(c, revision);
    store.transaction(() => {
      store.put("conversation", c);
      store.put("turn", { ...turn, question: revision.guide?.learnerRequest || "查看已有课程总览", state: "completed" });
    });
  }
  return c;
}
export function guideTurn(c: Conversation, r: KnowledgeRevision, prior?: Turn): Turn {
  return {
    ...prior, id: prior?.id || r.requestTurnId || randomUUID(), conversationId: c.id,
    guideRevisionId: r.id, question: prior?.question || r.guide?.learnerRequest || `生成${r.guide?.preset.name || "课程"}总览`,
    answer: r.summary, createdAt: prior?.createdAt || r.createdAt,
    snapshot: prior?.snapshot || { documentId: r.documentIds[0], documentIds: [...r.documentIds], courseId: r.courseId, conversationId: c.id, page: 1, rotation: 0, selectedText: "", scope: "full", extraPages: [], images: [], sources: [], ...r.settings },
    toolSources: r.frameworkSources || [], model: r.settings.model, reasoningEffort: r.settings.reasoningEffort,
    state: r.state === "building" ? "generating" : r.state === "paused" ? "stopped" : r.state === "completed" ? "completed" : "failed",
    error: r.error, durationMs: r.elapsedMs,
  };
}
