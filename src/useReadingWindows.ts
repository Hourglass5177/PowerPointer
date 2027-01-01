import { explanationQuestion, explanationSettingsKey, readExplanationSettings } from "../shared/explanation.ts";
import { ReadingClosures, type ClosingWindow } from "./readingClose.ts";
import { ReadingEdits } from "./readingEdits.ts";
import { ReadingTurns } from "./readingTurns.ts";
import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { subscribeLive } from "./liveEvents.ts";
import type { Reader } from "./useReader.ts";
import {
  type AISettings,
  type Conversation,
  type Course,
  type ReadingSession,
  type SelectionRef,
  type Turn,
  type KnowledgeChapter,
} from "../shared/types.ts";
import { currentModel, selectedModel, defaultEffort } from "../shared/ai.ts";
import type { PointerRequest } from "./selection.ts";
export function useReadingWindows(r: Reader) {
  const [sessions, setSessions] = useState<ReadingSession[]>([]),
    [turns] = useState(() => new ReadingTurns()),
    [focused, setFocused] = useState("");
  const [notesVersion, setNotesVersion] = useState(0);
  const [connected, setConnected] = useState(true),
    [cleanup, setCleanup] = useState<{ id: string; error?: string }[]>([]);
  const [knowledgeProgress, setKnowledgeProgress] = useState<
    {
      id: string;
      courseId: string;
      state: string;
      total: number;
      completed: number;
      failed: number;
      phase?: string;
      activeDocumentId?: string;
      activePages?: number[];
      resultVersion: number;
      guideProgress?: import("../shared/guide.ts").GuideProgress;
      reused?: number;
      chapters: Pick<KnowledgeChapter, "documentId" | "state" | "completed" | "failed" | "total">[];
    }[]
  >([]);
  const edits = useRef(new ReadingEdits());
  const draftIntent = useRef(new Map<string,string>());
  const [openingIds, setOpeningIds] = useState<Set<string>>(new Set());
  const queues = useRef(new Map<string, Promise<unknown>>()),
    closed = useRef(new Set<string>()),
    initialRequests = useRef(new Map<string, {question:string; settings:AISettings}>());
  const [closeFailures, setCloseFailures] = useState<ClosingWindow[]>([]);
  const closer = useRef<ReadingClosures | null>(null);
  if (!closer.current) closer.current = new ReadingClosures(closed.current,
    (id, branch) => api(`/reading/${id}${branch ? "?branch=true" : ""}`, {method: "DELETE"}),
    () => {
      setSessions(ss => ss.filter(s => !closed.current.has(s.id)));
      setFocused(id => closed.current.has(id) ? "" : id);
      setCloseFailures([...closer.current!.jobs.values()].filter(job => job.error));
      for (const target of closed.current) {
        turns.forget(target);
        queues.current.delete(target); initialRequests.current.delete(target); edits.current.forget(target); draftIntent.current.delete(target);
        try { sessionStorage.removeItem(`pointer-send-${target}`); localStorage.removeItem(`pointer-window-draft-${target}`); } catch {}
      }
    }, sessionStorage);
  useEffect(() => { if (r.ready) closer.current!.resume(); }, [r.ready]);
  type ReadingState = {
    sessions: ReadingSession[];
    turns: Turn[];
    courses?: Course[];
    cleanup?: { id: string; error?: string }[];
    knowledge?: typeof knowledgeProgress;
    notesVersion?: number;
  };
  const snapshot = useRef<ReadingState | undefined>(undefined);
  const readState = (value: ReadingState) => {
    const previous = snapshot.current;
    snapshot.current = value;
    if (value.sessions !== previous?.sessions)
      setSessions(value.sessions.filter(s => !closed.current.has(s.id)).map(s => edits.current.merge(s)));
    if (value.turns !== previous?.turns) turns.replace(value.turns, closed.current);
    if (value.courses && value.courses !== previous?.courses) r.setCourses(value.courses);
    if (value.cleanup && value.cleanup !== previous?.cleanup) setCleanup(value.cleanup);
    if (value.knowledge && value.knowledge !== previous?.knowledge) setKnowledgeProgress(value.knowledge);
    if (value.notesVersion !== undefined && value.notesVersion !== previous?.notesVersion) setNotesVersion(value.notesVersion);
  };
  useEffect(() => {
    if (!r.ready) return;
    return subscribeLive("/api/reading/events", {
      open: () => setConnected(true),
      message: readState,
      error: () => setConnected(false),
    });
  }, [r.ready]);
  const defaultConnection = r.ai.config?.preferences.defaultConnectionId;
  const chosen = currentModel(r.models, r.chatDraft, r.conversation, defaultConnection);
  const settings: AISettings = {
    connectionId: chosen?.connectionId || r.chatDraft.connectionId || r.conversation?.connectionId || defaultConnection,
    assistantId: r.chatDraft.assistantId,
    textOnly: r.chatDraft.textOnly,
    model: chosen?.model,
    reasoningEffort: r.chatDraft.reasoningEffort,
    agentTools: r.chatDraft.agentTools ?? true,
    webSearch: r.chatDraft.webSearch ?? false,
  };
  const [savedExplanation, setSavedExplanation] = useState<AISettings | undefined>(() => readExplanationSettings(localStorage));
  const [openingErrors, setOpeningErrors] = useState<Record<string, string>>({});
  const explanationSettings: AISettings = savedExplanation || {...settings, reasoningEffort: settings.reasoningEffort || defaultEffort(chosen)};
  const rememberExplanation = (value: AISettings) => {
    setSavedExplanation(value);
    try { localStorage.setItem(explanationSettingsKey, JSON.stringify(value)); } catch {}
  };
  useEffect(() => {
    const update = (e: StorageEvent) => { if (e.key === explanationSettingsKey) setSavedExplanation(readExplanationSettings(localStorage)); };
    window.addEventListener("storage", update); return () => window.removeEventListener("storage", update);
  }, []);
  const patch = (
    id: string,
    changes: Partial<Pick<ReadingSession, "draft" | "layout" | "settings">>,
  ) => {
    if (closed.current.has(id)) return Promise.resolve();
    const pending = edits.current.begin(id, changes);
    if (changes.settings) rememberExplanation(changes.settings);
    setSessions((ss) =>
      ss.map((s) => (s.id === id ? { ...s, ...changes, draft: s.draft } : s)),
    );
    const next = (queues.current.get(id) || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (!closed.current.has(id)) {
          const saved = await api<ReadingSession>(`/reading/${id}`, {
            method: "PATCH",
            body: JSON.stringify(changes),
          });
          if (!closed.current.has(id)) edits.current.acknowledge(pending, saved.revision);
          return saved;
        }
      });
    queues.current.set(id, next);
    return next;
  };
  const ask = async (id: string, question: string, requestId: string) => {
    if (!r.requireAI()) throw Error("连接 ChatGPT 后可继续发送，草稿已保留。");
    if (closed.current.has(id)) throw Error("解释窗已关闭");
    await queues.current.get(id);
    if (closed.current.has(id)) throw Error("解释窗已关闭");
    const t = await api<Turn>(`/reading/${id}/turns`, {
      method: "POST",
      body: JSON.stringify({ question, requestId }),
    });
    if (!closed.current.has(id)) turns.add(id, t);
    return t;
  };
  const open = async (request: PointerRequest, options: { settings: AISettings; prompt?: string; requestId: string; onCreated?: () => void }) => {
    if (!r.requireAI()) return;
    const selected = selectedModel(r.models, options.settings, defaultConnection);
    if (!selected) throw Error("记忆的模型当前不可用，请先选择模型。");
    const frozenSettings = initialRequests.current.get(options.requestId)?.settings || {...options.settings, deepThinking: !!options.settings.deepThinking, connectionId: selected.connectionId || "codex", model: selected.model,
      reasoningEffort: options.settings.reasoningEffort || defaultEffort(selected), assistantId:options.settings.assistantId || "explain", textOnly: options.settings.textOnly ?? false, webSearch: options.settings.webSearch ?? false, agentTools: options.settings.agentTools ?? true};
    rememberExplanation(frozenSettings);
    const id = options.requestId,
      width = Math.min(400, window.innerWidth - 24),
      height = Math.min(440, window.innerHeight - 120);
    const x =
      request.position.x + width + 24 < window.innerWidth
        ? request.position.x + 16
        : Math.max(12, request.position.x - width - 24);
    const y = Math.max(
      100,
      Math.min(window.innerHeight - height - 16, request.position.y),
    );
    const question = initialRequests.current.get(id)?.question || explanationQuestion(request.selection, options.prompt);
    initialRequests.current.set(id, {question, settings:frozenSettings});
    draftIntent.current.set(id, question);
    setOpeningIds(ids => new Set(ids).add(id));
    let session: ReadingSession;
    try { session = await api<ReadingSession>("/reading", {
      method: "POST",
      body: JSON.stringify({
        id,
        parentId: request.parentId,
        conversationId: (request.onReference ? request.conversationId : r.conversationId) || undefined,
        courseId: r.courseId || undefined,
        selection: request.selection,
        settings: frozenSettings,
        layout: {
          x: Math.min(1, x / Math.max(1, window.innerWidth - width)),
          y: Math.min(1, y / Math.max(1, window.innerHeight - height)),
          width,
          height,
          minimized: false,
        },
      }),
    });
    } catch (error) { setOpeningIds(ids => { const next=new Set(ids);next.delete(id);return next; }); throw error; }
    if (closed.current.has(id)) { setOpeningIds(ids => {const next=new Set(ids);next.delete(id);return next;}); return; }
    const opened = edits.current.merge({...session, draft: question});
    setSessions(ss => ss.some(s => s.id === id) ? ss.map(s => s.id === id ? opened : s) : [...ss, opened]);
    setFocused(id);
    options.onCreated?.();
    const sendKey = `pointer-send-${id}`;
    try {
      localStorage.setItem(`pointer-window-draft-${id}`, question);
      sessionStorage.setItem(sendKey, JSON.stringify({question, id}));
      await patch(id, {draft: question});
      await ask(id, question, id);
      sessionStorage.removeItem(sendKey);
      if (draftIntent.current.get(id) === question) {
        await patch(id, {draft: ""});
        if (localStorage.getItem(`pointer-window-draft-${id}`) === question) localStorage.removeItem(`pointer-window-draft-${id}`);
      }
    } catch (error: any) {
      if (!closed.current.has(id)) setOpeningErrors(old => ({...old, [id]: error.message}));
      if (error.status) sessionStorage.removeItem(sendKey);
    } finally { setOpeningIds(ids => { const next=new Set(ids);next.delete(id);return next; }); }
    return session;
  };
  const close = (id: string, branch = false) => closer.current!.close(id, branch, sessions);
  const retryClose = (id: string) => closer.current!.retry(id);
  const isClosed = (id: string) => closed.current.has(id);
  const promote = async (id: string) => {
    const c = await api<Conversation>(`/reading/${id}/promote`, {
      method: "POST",
    });
    if (
      c.courseId === r.courseId &&
      (!c.courseId ? c.documentId === r.docId : true)
    ) {
      await r.refreshConversations();
      r.setConversationId(c.id);
    } else {
      localStorage.setItem(
        `lecture-conv-${c.courseId ? "course-" + c.courseId : c.documentId}`,
        c.id,
      );
      r.setCourseId(c.courseId || "");
      r.setDocId(c.documentId);
    }
    return c;
  };
  return {
    sessions,
    turns,
    focused,
    setFocused,
    connected,
    cleanup,
    knowledgeProgress,
    notesVersion,
    settings,
    explanationSettings,
    rememberExplanation,
    openingErrors,
    openingIds,
    noteDraft: (id: string, value: string) => draftIntent.current.set(id,value),
    clearOpeningError: (id: string) => setOpeningErrors(old => { const next={...old};delete next[id];return next; }),
    patch,
    ask,
    open,
    close,
    retryClose,
    closeFailures,
    isClosed,
    promote,
  };
}
export type ReadingWindows = ReturnType<typeof useReadingWindows>;
