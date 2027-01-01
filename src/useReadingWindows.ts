import { explanationQuestion, explanationSettingsKey, readExplanationSettings } from "../shared/explanation.ts";
import { ReadingClosures, type ClosingWindow } from "./readingClose.ts";
import { ReadingEdits } from "./readingEdits.ts";
import { ReadingTurns, type OutgoingQuestion } from "./readingTurns.ts";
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
        queues.current.delete(target); initialRequests.current.delete(target); edits.current.forget(target);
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
    if (!previous) {
      // A refresh during submission must never automatically replay a model request.
      for (const s of value.sessions) {
        if (closed.current.has(s.id)) continue;
        const key = `pointer-send-${s.id}`;
        try {
          const request = JSON.parse(sessionStorage.getItem(key) || "null");
          if (!request?.question || !request.id) continue;
          if (turns.get(s.id).turns.some(t => t.requestId === request.id)) sessionStorage.removeItem(key);
          else turns.stage(s.id, { requestId: request.id, question: request.question, error: "上次发送尚未确认" });
        } catch {}
      }
    }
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
    if (changes.layout || changes.settings) setSessions((ss) =>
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
    const release = () => { if (queues.current.get(id) === next) queues.current.delete(id); };
    void next.then(release, release);
    return next;
  };
  const submit = async (id: string, request: OutgoingQuestion) => {
    const { question, requestId } = request;
    const key = `pointer-send-${id}`;
    try { sessionStorage.setItem(key, JSON.stringify({ question, id: requestId })); } catch {}
    try {
      // Respect saves already in flight (including a model change), without saving the question twice.
      await queues.current.get(id);
      if (closed.current.has(id)) return;
      const t = await api<Turn>(`/reading/${id}/turns`, {
        method: "POST",
        body: JSON.stringify({ question, requestId }),
      });
      if (closed.current.has(id)) return;
      turns.add(id, t);
    } catch (error: any) {
      turns.fail(id, requestId, error.message || "发送失败");
      return;
    }
    try {
      if (JSON.parse(sessionStorage.getItem(key) || "null")?.id === requestId) sessionStorage.removeItem(key);
    } catch {}
  };
  const ask = (id: string, question: string, retryId?: string) => {
    if (closed.current.has(id) || !r.requireAI()) return false;
    const request = { question, requestId: retryId || crypto.randomUUID() };
    if (!turns.stage(id, request)) return false;
    void submit(id, request);
    return true;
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
    const first = { question, requestId: id };
    if (!turns.stage(id, first)) return;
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
    } catch (error) {
      turns.fail(id, id, (error as Error).message);
      throw error;
    }
    if (closed.current.has(id)) return;
    const opened = edits.current.merge(session);
    setSessions(ss => ss.some(s => s.id === id) ? ss.map(s => s.id === id ? opened : s) : [...ss, opened]);
    setFocused(id);
    options.onCreated?.();
    await submit(id, first);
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
