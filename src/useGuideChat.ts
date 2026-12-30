import { useEffect, useRef, useState } from "react";
import { recentChats } from "./readingCache.ts";
import type { Conversation, Turn } from "../shared/types.ts";
import { activeStates } from "../shared/types.ts";
import { guideStyles, type GuideStyle } from "../shared/guide-view.ts";
import type { Reader } from "./useReader.ts";
import type { Overview } from "./useOverview.ts";
import { api } from "./api.ts";
import { subscribeLive } from "./liveEvents.ts";

const post = <T>(path: string, body: unknown) => api<T>(path, { method: "POST", body: JSON.stringify(body) });
type Draft = { text: string; quote?: string; scope?: string[] };
// This hook is mounted once per course. Scope drafts to the action as well as the conversation.
export function useGuideChat(r: Reader, o: Overview, readConversation: boolean) {
  const course = o.course?.id || "";
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [id, setId] = useState(() => {
    const current = localStorage.getItem("guide-chat:" + course);
    return current && recentChats.get(current) ? current : "";
  }),
    [base, setBase] = useState("");
  const [saved, save] = useState<{ id: string; turns: Turn[] }>({ id: "", turns: [] });
  const [generating, setGenerating] = useState(false);
  const [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(!id);
  const [error, setError] = useState(""),
    [connectionLost, setLost] = useState(false);
  const [style, setStyle] = useState<GuideStyle>(() => {
    const value = localStorage.getItem("guide-style:" + course);
    return value && Object.hasOwn(guideStyles, value) ? (value as GuideStyle) : "standard";
  });
  const opened = useRef(false);
  const subscribed = opened.current || readConversation;
  useEffect(() => {
    if (readConversation) opened.current = true;
  }, [readConversation]);
  const selected = useRef<string | null>(null),
    pending = useRef(false),
    request = useRef<{ key: string; id: string }>(undefined);
  const drafts = useRef(new Map<string, Draft>()),
    [, refresh] = useState(0);
  const conversation = conversations.find((c) => c.id === id);
  const snapshot = saved.id === id ? saved.turns : recentChats.get(id);
  const turns = snapshot || [];
  const revisionId =
    turns.findLast((t) => t.guideRevisionId)?.guideRevisionId ||
    conversation?.guideRevisionId ||
    base ||
    o.viewed?.id;
  const revision = o.revisions.find((v) => v.id === revisionId);
  const active = turns.find((t) => activeStates.includes(t.state));
  const generateMode = generating || (!o.current && !o.viewed?.summary && !o.building);
  const draftKey = generateMode ? "generate:" + course : id || "new:" + course + ":" + revisionId;
  function getDraft(key: string) {
    if (!drafts.current.has(key)) {
      let extra: Omit<Draft, "text"> = {};
      try {
        extra = JSON.parse(localStorage.getItem("guide-refs:" + key) || "{}");
      } catch {}
      drafts.current.set(key, {
        text: localStorage.getItem("guide-draft:" + key) || "",
        ...extra,
      });
    }
    return drafts.current.get(key)!;
  }
  const draft = getDraft(draftKey);
  function change(values: Partial<Draft>, key = draftKey) {
    const next = { ...getDraft(key), ...values };
    drafts.current.set(key, next);
    if (next.text) localStorage.setItem("guide-draft:" + key, next.text);
    else localStorage.removeItem("guide-draft:" + key);
    if (next.quote || next.scope)
      localStorage.setItem("guide-refs:" + key, JSON.stringify({ quote: next.quote, scope: next.scope }));
    else localStorage.removeItem("guide-refs:" + key);
    refresh((n) => n + 1);
  }
  const select = (value: string, revision = "") => {
    selected.current = value;
    setId(value);
    setBase(revision);
    setError("");
    setGenerating(false);
    localStorage.setItem("guide-chat:" + course, value);
    localStorage.setItem("guide-base:" + course, revision);
  };
  const remember = (c: Conversation) => setConversations((list) => [c, ...list.filter((v) => v.id !== c.id)]);
  useEffect(() => {
    if (!course || !r.ready) return;
    let stale = false;
    api<Conversation[]>("/conversations?courseId=" + course + "&kind=guide")
      .then((items) => {
        if (stale) return;
        const list = items
          .filter((c) => !c.archived)
          .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
        setConversations(list);
        if (selected.current === null) {
          const desired = localStorage.getItem("guide-chat:" + course);
          const first =
            desired === ""
              ? ""
              : list.find((c) => c.id === desired)?.id ||
                list.find((c) => c.guideRevisionId === o.current?.id)?.id ||
                list[0]?.id ||
                "";
          setId(first);
          selected.current = first;
          if (!first) setBase(localStorage.getItem("guide-base:" + course) || "");
        }
      })
      .catch((e) => !stale && setError(e.message))
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [course, r.ready, o.current?.id, o.building]);
  useEffect(() => {
    setLost(false);
    if (!id) {
      save({ id: "", turns: [] });
      return;
    }
    if (!subscribed) return;
    return subscribeLive("/api/conversations/" + id + "/events", {
      open: () => setLost(false),
      message: (turns: Turn[]) => {
        recentChats.set(id, turns);
        save({ id, turns });
      },
      error: () => setLost(true),
    });
  }, [id, subscribed]);
  const action = async (fn: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const create = async (revisionId?: string, branch?: { turnId: string; before: boolean }) => {
    const c = await post<Conversation>("/courses/" + course + "/conversations", {
      kind: "guide",
      revisionId,
      branch,
    });
    remember(c);
    return c;
  };
  function newConversation(revision = o.viewed?.id) {
    select("", revision);
  }
  function attach(quote: string, from?: string) {
    if (quote.length > 24000) {
      setError("选区超过 24,000 个字符，请缩小范围后再引用。");
      return;
    }
    const separate = !!from && revisionId !== from;
    if (separate) newConversation(from);
    setGenerating(false);
    change({ quote }, separate ? "new:" + course + ":" + from : id || "new:" + course + ":" + revisionId);
  }
  async function ask(target: string, question: string, values: Draft, requestId: string) {
    const result = await post<Turn>("/conversations/" + target + "/guide-turns", {
      ...o.settings,
      question,
      requestId,
      guideStyle: style,
      guideQuote: values.quote,
      guideScope: values.scope,
    });
    if (result.id)
      save((old) =>
        old.id !== target || old.turns.some((t) => t.id === result.id)
          ? old
          : { id: target, turns: [...old.turns, result] },
      );
    setConversations((list) =>
      list.map((c) =>
        c.id === target && !c.branchTurnId && (!id || !turns.some((t) => !t.guideRevisionId))
          ? { ...c, title: question.slice(0, 40) }
          : c,
      ),
    );
  }
  const send = () =>
    action(async () => {
      const question = draft.text.trim();
      if (!r.requireAI() || (!generateMode && (!question || active))) return;
      const requestKey = (target: string) => JSON.stringify([
        target, draft, style, o.settings, o.selected,
        generateMode && [o.preset.id, o.preset.updatedAt, o.reviewLimit],
      ]);
      const key = requestKey(draftKey);
      if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
      const token = request.current.id;
      if (generateMode) {
        const result = await o.start(false, question, undefined, token);
        if (!result) return;
        if (result.conversationId && !o.current) select(result.conversationId);
        setGenerating(false);
      } else {
        const target = id || (await create(revisionId)).id;
        if (!id) {
          const latest = getDraft(draftKey);
          change(latest, target);
          if (!selected.current) select(target);
          request.current = { key: requestKey(target), id: token };
          change({ text: "", scope: undefined, quote: undefined }, draftKey);
        }
        const sent = getDraft(target);
        await ask(target, question, draft, token);
        if (getDraft(target) === sent && sent.text === draft.text)
          change({ text: "", scope: undefined, quote: undefined }, target);
      }
      request.current = undefined;
      if (generateMode && getDraft(draftKey) === draft) change({ text: "", scope: undefined, quote: undefined });
    });
  const branch = (t: Turn, mode: "after" | "edit" | "retry") =>
    action(async () => {
      const revision = (mode === "after" && t.guideRevisionId) || t.snapshot.knowledgeRevisionId || revisionId;
      if (mode === "retry" && !r.requireAI()) return;
      const child = await create(revision, { turnId: t.id, before: mode !== "after" });
      select(child.id);
      if (mode === "after") return;
      const values = { text: t.question, quote: t.snapshot.guideQuote, scope: t.snapshot.guideScope };
      change(values, child.id);
      if (mode === "retry") {
        await ask(child.id, t.question, values, crypto.randomUUID());
        change({ text: "", quote: undefined, scope: undefined }, child.id);
      }
    });
  return {
    conversations,
    conversation,
    conversationId: id,
    revision,
    turns,
    draft,
    draftKey,
    change,
    attach,
    select,
    send,
    newConversation,
    style,
    chooseStyle: (s: GuideStyle) => {
      setStyle(s);
      localStorage.setItem("guide-style:" + course, s);
    },
    branch,
    generating,
    generateMode,
    setGenerating,
    active,
    error,
    setError,
    connectionLost,
    loading: loading || (subscribed && !!id && !snapshot),
    busy,
    stop: () =>
      action(async () => {
        if (active) await post("/turns/" + active.id + "/stop", {});
      }),
    resume: (t: Turn) =>
      action(async () => {
        if (r.requireAI()) await post("/turns/" + t.id + "/continue", {});
      }),
  };
}
export type GuideChat = ReturnType<typeof useGuideChat>;
