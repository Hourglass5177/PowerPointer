import { useEffect, useRef, useState } from "react";
import type { Conversation, Turn } from "../shared/types.ts";
import { activeStates } from "../shared/types.ts";
import type { Reader } from "./useReader.ts";
import type { Overview } from "./useOverview.ts";
import { api } from "./api.ts";
import { subscribeLive } from "./liveEvents.ts";

export function useGuideChat(r: Reader, o: Overview) {
  const courseId = o.course?.id, enabled = r.workspaceView === "overview" && r.ready;
  const [conversations, setConversations] = useState<Conversation[]>([]), [conversationId, setId] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]), [draft, setDraft] = useState(""), [generating, setGenerating] = useState(false);
  const [draftOwner, setDraftOwner] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [loading, setLoading] = useState(true), [connectionLost, setConnectionLost] = useState(false);
  const scope = useRef(courseId); scope.current = courseId;
  const selected = useRef(conversationId); selected.current = conversationId;
  const generationRequest = useRef<string | undefined>(undefined);
  const conversation = conversations.find(c => c.id === conversationId);
  const draftKey = conversationId || `new:${courseId || "none"}`;
  const active = turns.find(t => activeStates.includes(t.state));
  const select = (id: string) => { setId(id); if (courseId) localStorage.setItem(`guide-chat:${courseId}`, id); setError(""); setGenerating(false); o.setHistory(false); };
  useEffect(() => {
    selected.current = "";
    setConversations([]); setId(""); setTurns([]); setError(""); setLoading(true);
  }, [courseId]);
  useEffect(() => {
    if (!enabled || !courseId) { setLoading(false); return; }
    let disposed = false;
    void (async () => {
      try {
        let list = await api<Conversation[]>(`/conversations?courseId=${courseId}&kind=guide`);
        list = list.filter(c => !c.archived).sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
        if (disposed) return;
        setConversations(list);
        const desired = selected.current || localStorage.getItem(`guide-chat:${courseId}`);
        setId(desired === "" ? "" : list.find(c => c.id === desired)?.id || list[0]?.id || "");
      } catch (e) { if (!disposed) setError((e as Error).message); }
      finally { if (!disposed) setLoading(false); }
    })();
    return () => { disposed = true; };
  }, [enabled, courseId, o.resultVersion, o.selected.length]);
  useEffect(() => {
    setTurns([]); setConnectionLost(false); generationRequest.current = undefined;
    if (!enabled || !courseId) return;
    setDraft(localStorage.getItem(`guide-draft:${draftKey}`) || ""); setDraftOwner(draftKey);
    if (!conversationId) return;
    return subscribeLive(`/api/conversations/${conversationId}/events`, {
      open: () => setConnectionLost(false),
      message: setTurns,
      error: () => setConnectionLost(true),
    });
  }, [enabled, draftKey]);
  useEffect(() => { if (courseId && draftOwner === draftKey) localStorage.setItem(`guide-draft:${draftKey}`, draft); }, [draft, draftKey, draftOwner, courseId]);
  const action = async (fn: () => Promise<unknown>) => {
    if (busy) return; setBusy(true); setError(""); const original = courseId;
    try { await fn(); } catch (e) { if (scope.current === original) setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const newConversation = () => action(async () => {
    select(""); setTurns([]);
  });
  const firstGeneration = !conversation?.guideRevisionId && !turns.length;
  const generateMode = generating || firstGeneration;
  const send = () => action(async () => {
    if (!courseId || active || o.building || !r.requireAI()) return;
    if (generateMode) {
      generationRequest.current ||= crypto.randomUUID();
      const revision = await o.start(false, draft.trim(), conversationId || undefined, generationRequest.current);
      if (!revision) return;
      generationRequest.current = undefined;
      if (scope.current === courseId && selected.current === conversationId && revision.conversationId) {
        localStorage.removeItem(`guide-draft:${draftKey}`);
        select(revision.conversationId);
      }
    } else {
      if (!draft.trim()) return;
      await api(`/conversations/${conversationId}/guide-turns`, { method: "POST", body: JSON.stringify({ ...o.settings, question: draft.trim(), requestId: crypto.randomUUID() }) });
    }
    if (scope.current === courseId && selected.current === conversationId) { setDraft(""); setGenerating(false); }
  });
  const stop = () => action(async () => {
    if (o.building) { o.stop(); return; }
    if (active) await api(`/turns/${active.id}/stop`, { method: "POST" });
  });
  const retry = (turn: Turn) => action(async () => {
    const revision = o.revisions.find(k => k.id === turn.guideRevisionId && k.requestTurnId === turn.id);
    if (revision) await api(`/knowledge/${revision.id}/resume`, { method: "POST", body: JSON.stringify({ retryFailed: true }) });
    else await api(`/turns/${turn.id}/retry`, { method: "POST", body: JSON.stringify({ requestId: crypto.randomUUID() }) });
  });
  const prepareGeneration = () => { setGenerating(true); setDraft(o.revisions.find(k => k.id === conversation?.guideRevisionId)?.guide?.learnerRequest || ""); o.setHistory(false); };
  const changeDraft = (text: string) => { generationRequest.current = undefined; setDraft(text); };
  return { conversations, conversation, conversationId, select, turns, draft, setDraft: changeDraft, generateMode, setGenerating, busy, loading, error, connectionLost, active, send, stop, retry, newConversation, prepareGeneration };
}
