import { learningSeed } from "./learning-background.ts";
import { discussionCheckpoint } from "./learning-nodes.ts";
import { guideTurnForView, referenced } from "../shared/guide-view.ts";
import { randomUUID } from "node:crypto";
import type { Store } from "./store.ts";
import type { Conversation, Course, KnowledgeRevision, Turn } from "../shared/types.ts";
import { courseRoot } from "./learning-nodes.ts";
import { materialSnapshots } from "./material-context.ts";

export function conversationGuide(store: Store, conversation: Conversation) {
  const referenced = [...store.guideView(conversation.id)].reverse().find(t => t.guideRevisionId)?.guideRevisionId;
  const id = referenced || conversation.guideRevisionId;
  return id ? store.get<KnowledgeRevision>("knowledge", id) : undefined;
}

export function guideSourceContext(store: Store, turn: Turn) {
  const ids = turn.snapshot.documentIds || [turn.snapshot.documentId];
  const base = turn.snapshot.knowledgeRevisionId ? store.get<KnowledgeRevision>("knowledge", turn.snapshot.knowledgeRevisionId) : undefined;
  const materials = materialSnapshots(store, ids, turn.snapshot.courseId);
  if (turn.snapshot.guideScope) return "资料范围仅限本次提问。仅依据下列材料回答和引用，资料不足时说明缺口。课程总览及原有资料选择保持原样。\n"+JSON.stringify(materials.map(m=>({id:m.documentId,name:store.document(m.documentId)?.name,purpose:m.purpose,note:m.note})));
  return `本轮选定资料目录（目录不代表已读正文）：${JSON.stringify(materials.map(m => ({ id: m.documentId, name: store.document(m.documentId)?.name, purpose: m.purpose, note: m.note })))}
相对正在讨论的总览，新增资料：${JSON.stringify(ids.filter(id => !base?.documentIds.includes(id)))}；移出资料：${JSON.stringify((base?.documentIds || []).filter(id => !ids.includes(id)))}。
${base?.qualityIssues?.length ? `这份草稿已保存，尚未通过审稿；继续修改时从该稿续接，不要重新生成或重读已完成的证据。待修订意见：${JSON.stringify(base.qualityIssues)}` : ""}
资料变化不妨碍继续问答。用户要求增量更新时，优先读取新增资料及相关旧资料，基于当前总览局部修订，保留未受影响的章节和学习安排；删除已移出资料的引用。新增作业须核对原题与官方答案，参考答案不能重复计为新题。改稿必须覆盖本轮全部所选资料的有效引用。`;
}

// A branch shares the immutable course result. Only freeze the discussion since that result.
export function guideDiscussionSeed(store:Store,parent:Conversation,revision:KnowledgeRevision,previous:Turn[]){
  const boundary=previous.findLastIndex(t=>t.guideRevisionId && t.answer===store.get<KnowledgeRevision>("knowledge",t.guideRevisionId)?.summary);
  const prefix=previous.slice(boundary+1).map(guideTurnForView);
  const seed=parent.readingSeed?.level==="conversation" && parent.guideRevisionId===revision.id
    ? parent.readingSeed : revision.checkpoint && learningSeed(revision.checkpoint);
  return discussionCheckpoint(store,{...parent,readingSeed:seed},prefix,"conversation") || seed;
}

export function createGuideConversation(store: Store, course: Course, revision?: KnowledgeRevision, branch?: {turnId:string; before?:boolean}): Conversation {
  const documentId = revision?.documentIds.find(id => store.document(id)) || course.selectedDocumentIds.find(id => store.document(id));
  if (!documentId) throw Error("请先为课程选择资料");
  const c: Conversation = {
    id: randomUUID(), kind: "guide", courseId: course.id, documentId,
    title: `${course.name} · ${revision?.guide?.preset.name || "课程总览"}`, titleEdited: true,
    guideRevisionId: revision?.id, readingSeed: revision?.checkpoint ? learningSeed(revision.checkpoint) : courseRoot(store, course.id, documentId),
    createdAt: new Date().toISOString(),
  };
  if (branch) {
    const target = store.turn(branch.turnId);
    const parent = target && store.conversation(target.conversationId);
    if (!target || parent?.kind !== "guide" || parent.courseId !== course.id || !revision) throw Error("分支起点不属于当前课程");
    const history = store.turnsOf(parent.id);
    const end = history.findIndex(t=>t.id===target.id);
    if (end < 0 || (!branch.before && target.state !== "completed")) throw Error("请选择已完成的回答作为分支起点");
    const previous = history.slice(0, end + (branch.before ? 0 : 1));
    const baseId = previous.at(-1)?.guideRevisionId || previous.at(-1)?.snapshot.knowledgeRevisionId || target.snapshot.knowledgeRevisionId || parent.guideRevisionId;
    if (baseId !== revision.id) throw Error("请选择与分支对应的总览版本");
    c.readingSeed=guideDiscussionSeed(store,parent,revision,previous);
    c.branchTurnId = target.id; c.parentConversationId = parent.id;
    c.title = target.question.slice(0,36) + " · 分支";
  }
  if (revision?.summary) {
    const turn = guideTurn(c, revision);
    store.transaction(() => {
      store.put("conversation", c);
      store.put("turn", { ...turn, id:randomUUID(), question: revision.guide?.learnerRequest || "查看已有课程总览", state: "completed" });
    });
  }
  return c;
}
export function guideTurn(c: Conversation, r: KnowledgeRevision, prior?: Turn): Turn {
  return {
    ...prior, id: prior?.id || r.requestTurnId || randomUUID(), conversationId: c.id,
    guideRevisionId: r.id, question: prior?.question || r.guide?.learnerRequest || `生成${r.guide?.preset.name || "课程"}总览`,
    answer: r.state === "completed" ? r.summary : "", createdAt: prior?.createdAt || r.createdAt,
    snapshot: prior?.snapshot || { documentId: r.documentIds[0], documentIds: [...r.documentIds], courseId: r.courseId, conversationId: c.id, page: 1, rotation: 0, selectedText: "", scope: "full", extraPages: [], images: [], sources: [], ...r.settings },
    toolSources: r.state === "completed" ? referenced(r.summary, r.frameworkSources || []) : [], model: r.settings.model, reasoningEffort: r.settings.reasoningEffort,
    state: r.state === "building" ? "generating" : r.state === "paused" ? "stopped" : r.state === "completed" ? "completed" : "failed",
    error: r.error, durationMs: r.elapsedMs,
  };
}
