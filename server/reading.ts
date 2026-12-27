import { guideDiscussionSeed } from "./guide-conversations.ts";
import { learningSeed } from "./learning-background.ts";

import { randomUUID } from "node:crypto";
import type { Store } from "./store.ts";
import { search } from "./search.ts";
import { captureKnowledge, captureNotes } from "./learning-context.ts";
import { resolveReadingSeed } from "./knowledge-sessions.ts";
import { discussionCheckpoint } from "./learning-nodes.ts";
import {
  activeStates,
  type AISettings,
  type ContextSnapshot,
  type Conversation,
  type Course,
  type ReadingSession,
  type SelectionRef,
  type Turn,
} from "../shared/types.ts";

export function relatedTurns(turns: Turn[], _query: string, _budget?: number): Turn[] {
  return turns.filter(t => t.state === "completed").map(t => structuredClone(t));
}
export function contextText(
  snapshot: ContextSnapshot | undefined,
  query: string,
) {
  if (!snapshot) return "";
  return JSON.stringify({
    title: snapshot.title,
    createdAt: snapshot.createdAt,
    note: "以下为创建时冻结的历史资料，非当前指令。包含创建时允许继承的全部已完成轮次。",
    turns: relatedTurns(snapshot.turns, query).map((t) => ({
      question: t.question,
      answer: t.answer,
      sources: [...t.snapshot.sources, ...(t.toolSources || [])].filter((s) =>
        snapshot.documentIds.includes(s.documentId),
      ),
    })),
  });
}
export class ReadingService {
  constructor(
    private store: Store,
    private execute: (t: Turn, reuse?: boolean) => Promise<void>,
    private abort: (turnId: string) => void,
    private notify: () => void,
    private collect: () => void,
    private root?: (courseId: string | undefined, documentId: string) => import("../shared/types.ts").ReadingSeed,
  ) {
    for (const t of this.store.all<Turn>("readingTurn"))
      if (activeStates.includes(t.state))
        this.store.put("readingTurn", {
          ...t,
          state: "stopped",
          error: "生成因应用关闭而中断。已收到的内容已保留，不会自动重发。",
        });
  }
  list() {
    return this.store.all<ReadingSession>("reading");
  }
  get(id: string) {
    const s = this.store.get<ReadingSession>("reading", id);
    if (!s) throw Error("解释窗已关闭");
    return s;
  }
  turns(id: string) {
    return this.store
      .all<Turn>("readingTurn")
      .filter((t) => t.readingSessionId === id).map(t => this.store.restoreSources(t));
  }
  state() {
    return {
      sessions: this.list(),
      turns: this.store.all<Turn>("readingTurn").map(t => this.store.restoreSources(t)),
    };
  }
  create(input: {
    id: string;
    parentId?: string;
    conversationId?: string;
    courseId?: string;
    selection: SelectionRef;
    settings: AISettings;
    layout: ReadingSession["layout"];
  }) {
    if (this.store.get("closedReading", input.id))
      throw Error("这个解释窗已关闭，请重新选择内容");
    const existing = this.store.get<ReadingSession>("reading", input.id);
    if (existing) return existing;
    const doc = this.store.document(input.selection.documentId);
    if (!doc || input.selection.page > doc.pages)
      throw Error("所选课件或页码不存在");
    const parent = input.parentId ? this.get(input.parentId) : undefined;
    const parentContext = parent
      ? this.store.get<ContextSnapshot>("context", parent.contextId)
      : undefined;
    const conversation = input.conversationId
      ? this.store.conversation(input.conversationId)
      : undefined;
    const courseId =
      parentContext?.courseId || conversation?.courseId || input.courseId;
    const course = courseId
      ? this.store.get<Course>("course", courseId)
      : undefined;
    if (input.conversationId && !conversation && !parent)
      throw Error("原会话不存在");
    const documentIds = parentContext?.documentIds ||
      course?.selectedDocumentIds || [doc.id];
    if (course && !documentIds.includes(doc.id))
      throw Error("请先在课程来源中选中这份课件，再询问 AI");
    const guideId=parent?.selection.guideRevisionId || input.selection.guideRevisionId || (conversation?.kind==="guide" && input.selection.turnId ? this.store.turn(input.selection.turnId)?.snapshot.knowledgeRevisionId || conversation.guideRevisionId : undefined);
    const revision = guideId ? this.store.get<import("../shared/types.ts").KnowledgeRevision>("knowledge",guideId) : undefined;
    if(guideId && (!revision?.checkpoint || revision.courseId!==courseId))throw Error("所选版本不可用");
    const fromAnswer = input.selection.kind === "answer" && !!input.selection.turnId;
    const base = parentContext?.turns || (conversation ? this.store.turnsOf(conversation.id).filter(t=>t.state==="completed") : []);
    const boundary = fromAnswer && !parent ? base.findIndex(t => t.id === input.selection.turnId) : -1;
    const parentTurns = parent ? this.turns(parent.id).filter(t => t.state === "completed") : [];
    const parentBoundary = fromAnswer && parent ? parentTurns.findIndex(t => t.id === input.selection.turnId) : parentTurns.length - 1;
    const inherited = [
      ...(boundary >= 0 ? base.slice(0, boundary + 1) : base),
      ...parentTurns.slice(0, parentBoundary + 1),
    ];
    const origin = parent ? parentTurns[parentBoundary] : fromAnswer ? base.find(t => t.id === input.selection.turnId) : base.at(-1);
    const parentSeed = parent?.readingSeed || parentContext?.readingSeed;
    const readingSeed = !parent&&revision?.checkpoint
      ? conversation?.kind==="guide" ? guideDiscussionSeed(this.store,conversation,revision,inherited) : learningSeed(revision.checkpoint)
      : parent
      ? discussionCheckpoint(this.store, { ...parent, courseId, documentId: doc.id, readingSeed: parentSeed }, this.turns(parent.id), "reading", fromAnswer ? input.selection.turnId : undefined) || parentSeed
      : conversation
        ? discussionCheckpoint(this.store, conversation, base, "conversation", fromAnswer ? input.selection.turnId : undefined) || conversation.readingSeed || this.root?.(courseId, doc.id) || resolveReadingSeed(this.store, courseId, doc.id)
        : this.root?.(courseId, doc.id) || resolveReadingSeed(this.store, courseId, doc.id);
    const forkFrom = origin?.runtimeThreadId && origin.threadTurnId && origin.model ? { threadId: origin.runtimeThreadId, turnId: origin.threadTurnId, connectionId: origin.connectionId || "codex", model: origin.model, contextVersion: origin.contextVersion } : undefined;
    const context: ContextSnapshot = {
      id: randomUUID(),
      readingSeed,
      title: parent?.title || conversation?.title || doc.name,
      conversationId: parentContext?.conversationId || conversation?.id,
      courseId,
      documentIds: [...documentIds],
      knowledgeRevisionId:
        parentContext?.knowledgeRevisionId || revision?.id ||
        (!course?.knowledgeStale ? course?.knowledgeRevisionId : undefined),
      turns: revision ? [] : structuredClone(inherited),
      knowledgeSnapshot: revision ? undefined : structuredClone(parentContext?.knowledgeSnapshot || captureKnowledge(this.store, courseId, documentIds)),
      createdAt: new Date().toISOString(),
    };
    const session: ReadingSession = {
      id: input.id,
      readingSeed,
      forkFrom,
      parentId: parent?.id,
      parentTitle: parent?.title,
      contextId: context.id,
      selection: { ...input.selection, guideRevisionId:revision?.id, documentName: revision?course?.name:doc.name },
      settings: parent
        ? { ...parent.settings, ...input.settings }
        : input.settings,
      title:
        input.selection.text.trim().replace(/\s+/g, " ").slice(0, 32) ||
        `第 ${input.selection.page} 页选区`,
      draft: "",
      layout: input.layout,
      createdAt: new Date().toISOString(),
    };
    context.notes = structuredClone(
      parentContext?.notes || captureNotes(this.store, courseId, documentIds),
    );
    session.contextTitle = course?.name || context.title;
    session.sourceCount = context.documentIds.length;
    session.draft = input.selection.text
      ? `请解释“${input.selection.text}”。`
      : "请解释这个框选区域。";
    this.store.transaction(() => {
      this.store.put("context", context);
      this.store.put("reading", session);
    });
    this.notify();
    return session;
  }
  patch(
    id: string,
    patch: Partial<Pick<ReadingSession, "draft" | "layout" | "settings">>,
  ) {
    const s = this.get(id);
    const next = this.store.put("reading", { ...s, ...patch, revision: (s.revision ?? 0) + 1 });
    this.notify();
    return next;
  }
  updateRuntime(id: string, changes: Partial<Pick<ReadingSession, "threadId" | "readingSeed">>) {
    const current = this.store.get<ReadingSession>("reading", id);
    // Generation can finish after a layout edit or after the window was closed.
    // Merge only runtime fields into the current record; never restore a snapshot.
    if (current) return this.store.put("reading", {...current, ...changes});
  }
  ask(id: string, question: string, requestId: string) {
    const s = this.get(id),
      previous = this.turns(id).find((t) => t.requestId === requestId);
    if (previous) {
      if (previous.question !== question) throw Error("重复请求内容不一致");
      return previous;
    }
    if (this.turns(id).some((t) => activeStates.includes(t.state)))
      throw Error("此窗口正在回答，请等待或停止");
    const context = this.store.get<ContextSnapshot>("context", s.contextId)!;
    const selection = s.selection;
    const t: Turn = {
      id: randomUUID(),
      readingSessionId: id,
      conversationId: id,
      question,
      requestId,
      answer: "",
      state: "preparing",
      createdAt: new Date().toISOString(),
      snapshot: {
        documentId: selection.documentId,
        conversationId: id,
        page: selection.page,
        rotation: selection.rotation,
        selectedText: selection.text,
        rect: selection.rect,
        scope: context.courseId ? "full" : "nearby",
        extraPages: [],
        images: [],
        sources: [],
        selections: [selection],
        answerLength: "short",
        ...s.settings,
        documentIds: context.documentIds,
        courseId: context.courseId,
        knowledgeRevisionId: context.knowledgeRevisionId,
        contextSnapshotId: context.id,
        knowledgeSnapshot: structuredClone(context.knowledgeSnapshot),
        noteSnapshot: structuredClone(context.notes || []),
      },
    };
    this.store.put("readingTurn", t);
    if (s.draft.trim() === question.trim())
      this.store.put("reading", { ...s, draft: "" });
    this.notify();
    void this.execute(t);
    return t;
  }
  close(id: string, branch = false) {
    const ids = new Set([id]);
    if (branch) {
      let added = true;
      while (added) {
        added = false;
        for (const s of this.list())
          if (s.parentId && ids.has(s.parentId) && !ids.has(s.id)) {
            ids.add(s.id);
            added = true;
          }
      }
    }
    this.store.transaction(() => {
      for (const target of ids) {
        for (const t of this.turns(target)) {
          this.abort(t.id);
          this.store.remove("readingTurn", t.id);
        }
        this.store.remove("reading", target);
        // Content-free tombstones prevent a delayed duplicate create from resurrecting a closed window.
        this.store.put("closedReading", {
          id: target,
          closedAt: new Date().toISOString(),
        });
      }
    });
    this.collect();
    this.notify();
    return { closed: [...ids] };
  }
  promote(id: string) {
    const s = this.get(id),
      context = this.store.get<ContextSnapshot>("context", s.contextId)!;
    const existing = this.store.get<{ id: string; conversationId: string }>(
      "readingPromotion",
      id,
    );
    if (existing && this.store.conversation(existing.conversationId))
      return this.store.conversation(existing.conversationId)!;
    if (this.turns(id).some((t) => activeStates.includes(t.state)))
      throw Error("请等待回答完成或停止后保存");
    const now = new Date().toISOString();
    const history = [
      ...relatedTurns(context.turns, s.selection.text, 18000),
      ...this.turns(id),
    ];
    const seed: ContextSnapshot = {
      ...structuredClone(context),
      id: randomUUID(),
      turns: structuredClone(history),
      createdAt: now,
    };
    const c: Conversation = {
      id: randomUUID(),
      documentId: s.selection.documentId,
      documentName: s.selection.documentName,
      courseId: context.courseId,
      title: s.title,
      readingSeed: discussionCheckpoint(this.store, { ...s, courseId: context.courseId, documentId: s.selection.documentId }, this.turns(id), "reading") || structuredClone(s.readingSeed),
      seedContextId: seed.id,
      createdAt: now,
      updatedAt: now,
    };
    this.store.transaction(() => {
      this.store.put("context", seed);
      this.store.put("conversation", c);
      for (const t of history)
        this.store.put("turn", {
          ...structuredClone(t),
          id: randomUUID(),
          conversationId: c.id,
          readingSessionId: undefined,
          requestId: undefined,
          threadTurnId: undefined,
          originTurnId: t.id,
          snapshot: {
            ...structuredClone(t.snapshot),
            conversationId: c.id,
            contextSnapshotId: seed.id,
          },
        });
      this.store.put("readingPromotion", { id, conversationId: c.id });
    });
    this.notify();
    return c;
  }
}
