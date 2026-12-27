import { useEffect, useRef, useState } from "react";
import type { Reader } from "./useReader.ts";
import type { ReadingWindows } from "./useReadingWindows.ts";
import type { AISettings, Course, KnowledgeReadSession, KnowledgeRevision } from "../shared/types.ts";
import { api } from "./api.ts";
import { defaultEffort, modelEfforts, selectedModel } from "../shared/ai.ts";
import { defaultGuidePresets, type GuidePreset } from "../shared/guide.ts";

export function useOverview(r: Reader, windows: ReadingWindows) {
  const course = r.course, courseId = course?.id, enabled = r.workspaceView === "overview";
  const activeCourse = useRef(courseId); activeCourse.current = courseId;
  const [saved, setSaved] = useState<{ courseId?: string; revisions: KnowledgeRevision[] }>({ revisions: [] });
  const revisions = saved.courseId === courseId ? saved.revisions : [];
  const [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [pendingCourse, setPendingCourse] = useState<string>();
  const pending = useRef<string | undefined>(undefined);
  const busy = !!courseId && pendingCourse === courseId;
  const [choice, setChoice] = useState<AISettings>(() => ({ ...windows.settings, webSearch: localStorage.getItem("overview-web") !== "false" }));
  const [presets, setPresets] = useState<GuidePreset[]>(defaultGuidePresets), [presetId, setPresetId] = useState(() => localStorage.getItem("overview-preset") || "mastery");
  const preset = presets.find(p => p.id === presetId) || presets[0];
  const initializedPreset = useRef(false);
  useEffect(() => {
    if (!r.ready) return;
    let live = true;
    api<GuidePreset[]>("/ai/guide-presets").then(items => {
      if (!live || !items.length) return;
      setPresets(items);
      const chosen = items.find(p => p.id === presetId) || items[0];
      if (!initializedPreset.current) {
        initializedPreset.current = true;
        let saved: { presetId: string; updatedAt: string; settings: GuidePreset["settings"] } | null = null;
        try { saved = JSON.parse(localStorage.getItem("overview-ai") || "null"); } catch {}
        const last = saved?.presetId === chosen.id && saved.updatedAt === chosen.updatedAt ? saved.settings : {};
        setChoice(s => ({ ...s, ...chosen.settings, ...last }));
      }
      if (chosen.id !== presetId) setPresetId(chosen.id);
    }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [r.ready, r.ai.config]);
  const model = selectedModel(r.models, choice, r.ai.config?.preferences.defaultConnectionId);
  const settings: AISettings = {
    ...choice,
    connectionId: model?.connectionId || choice.connectionId || r.ai.config?.preferences.defaultConnectionId || "codex",
    model: model?.model || choice.model,
    reasoningEffort: choice.reasoningEffort && modelEfforts(model).includes(choice.reasoningEffort)
      ? choice.reasoningEffort : defaultEffort(model),
    textOnly: preset.images === "text" || model?.capabilities?.vision === false,
  };
  const changeSettings = (patch: AISettings, target = preset) => {
    const next = { ...settings, ...patch };
    setChoice(next);
    const { connectionId, model, reasoningEffort, webSearch } = next;
    localStorage.setItem("overview-ai", JSON.stringify({
      presetId: target.id, updatedAt: target.updatedAt, settings: { connectionId, model, reasoningEffort, webSearch },
    }));
    localStorage.setItem("overview-web", String(!!webSearch));
  };
  const choosePreset = (id: string) => {
    const value = presets.find(p => p.id === id);
    if (!value) return;
    setPresetId(id);
    localStorage.setItem("overview-preset", id);
    changeSettings(value.settings, value);
  };
  const [history, setHistory] = useState(false), [selectedHistory, setSelectedHistory] = useState("");
  const [details, setDetails] = useState(false), [record, setRecord] = useState<KnowledgeReadSession>(), [recordId, setRecordId] = useState("");
  const [recordLoading, setRecordLoading] = useState(false), [recordError, setRecordError] = useState("");
  const [now, setNow] = useState(Date.now());
  const resultVersion = windows.knowledgeProgress.filter(p => p.courseId === courseId).map(p => `${p.id}:${p.resultVersion}:${p.state}`).join("|");
  useEffect(() => {
    setError(""); setHistory(false); setSelectedHistory(""); setDetails(false); setRecordId(""); setRecord(undefined);
  }, [courseId]);
  useEffect(() => {
    if (!enabled || !courseId) { setLoading(false); return; }
    let disposed = false;
    if (saved.courseId !== courseId) setLoading(true);
    api<KnowledgeRevision[]>(`/courses/${courseId}/knowledge?view=guide`)
      .then(revisions => { if (!disposed) { setSaved({ courseId, revisions }); setError(""); } })
      .catch(e => { if (!disposed) setError(e.message); })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [enabled, courseId, windows.knowledgeProgress.filter(p=>p.courseId===courseId).map(p=>p.id+":"+p.state).join(),course?.knowledgeRevisionId]);
  const latest = [...revisions].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
  const running = revisions.find(k => k.state === "building");
  const building = !!running || windows.knowledgeProgress.some(p => p.courseId === courseId && p.state === "building");
  const completed = revisions.filter(k => k.kind === "guide" && k.publication !== "draft" && k.state === "completed" && k.summary)
    .sort((a, b) => (a.summaryUpdatedAt || a.createdAt).localeCompare(b.summaryUpdatedAt || b.createdAt));
  const current = completed.find(k => k.id === course?.knowledgeRevisionId) || completed.at(-1);
  const viewed = history ? revisions.find(k => k.id === selectedHistory) || latest : current;
  const status=windows.knowledgeProgress.find(p=>p.id===(running||latest)?.id);
  const task = running && status?.phase ? {...running,phase:status.phase as KnowledgeRevision["phase"]} : running||latest;
  const progress = status?.guideProgress;
  const recordRevision = history ? viewed : task || current;
  const sessionOptions = [
    ...(recordRevision?.courseSessionId ? [{ id: recordRevision.courseSessionId, title: "课程会话" }] : []),
    ...(recordRevision?.chapters.filter(c => c.sessionId).map(c => ({ id: c.sessionId!, title: r.documents.find(d => d.id === c.documentId)?.name || "历史课件" })) || []),
    ...(recordRevision?.tasks?.filter(t => t.sessionId).map(t => ({ id: t.sessionId!, title: `${t.title}${t.reused ? " · 已复用" : ""}` })) || []),
  ];
  const activeRecordId = sessionOptions.find(s => s.id === recordId)?.id || sessionOptions[0]?.id;
  useEffect(() => {
    if (!building || !enabled) return;
    setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [building, enabled]);
  useEffect(() => {
    let disposed = false;
    setRecord(undefined); setRecordError(""); setRecordLoading(false);
    if (details && activeRecordId && enabled) {
      setRecordLoading(true);
      api<KnowledgeReadSession>(`/knowledge/sessions/${activeRecordId}`).then(s => { if (!disposed) setRecord(s); })
        .catch(e => { if (!disposed) setRecordError(e.message); }).finally(() => { if (!disposed) setRecordLoading(false); });
    }
    return () => { disposed = true; };
  }, [details, activeRecordId, resultVersion, enabled]);
  const perform = async <T,>(action: () => Promise<T>, refresh = true): Promise<T | undefined> => {
    if (!courseId || pending.current === courseId) return;
    pending.current = courseId; setPendingCourse(courseId); setError("");
    try {
      const result = await action();
      if (refresh) {
        const revisions = await api<KnowledgeRevision[]>(`/courses/${courseId}/knowledge?view=guide`);
        if (activeCourse.current === courseId) setSaved({ courseId, revisions });
      }
      return result;
    } catch (e) { if (activeCourse.current === courseId) setError((e as Error).message); }
    finally { if (pending.current === courseId) { pending.current = undefined; setPendingCourse(undefined); } }
  };
  const documents = (course?.documentIds || []).map(id => r.documents.find(d => d.id === id)).filter(d => !!d);
  const ids = documents.map(d => d.id), selected = (course?.selectedDocumentIds || []).filter(id => ids.includes(id));
  const pages = documents.filter(d => selected.includes(d.id)).reduce((n, d) => n + d.pages, 0);
  const select = (next: string[]) => {
    if (building || loading) return;
    void perform(async () => {
      const saved = await api<Course>(`/courses/${courseId}`, { method: "PATCH", body: JSON.stringify({ selectedDocumentIds: next }) });
      r.setCourses(courses => courses.map(c => c.id === saved.id ? saved : c));
    }, false);
  };
  const readyToGenerate = !busy && !loading && !building && !!selected.length && !!model && !documents.some(d => selected.includes(d.id) && d.indexStatus === "indexing");
  const start = (force = false, learnerRequest = "", conversationId?: string, requestId: string = crypto.randomUUID()) => {
    if (!readyToGenerate || !r.requireAI()) return;
    setHistory(false);
    return perform(() => api<KnowledgeRevision>(`/courses/${courseId}/knowledge`, { method: "POST", body: JSON.stringify({ ...settings, presetId: preset.id, kind: "guide", force, learnerRequest, conversationId, requestId }) }));
  };
  const adopt = (revision: KnowledgeRevision, section?:string) => perform(async () => {
    const saved = await api<KnowledgeRevision>(`/knowledge/${revision.id}/adopt`, { method: "POST", body: JSON.stringify({ expectedRevisionId: course?.knowledgeRevisionId, section, restore:revision.publication==="adopted" }) });
    r.setCourses(items => items.map(c => c.id === courseId ? { ...c, knowledgeRevisionId: saved.id, knowledgeStale: false } : c));
    return saved;
  });
  const stop = () => { if (running) void perform(() => api(`/knowledge/${running.id}/cancel`, { method: "POST" })); };
  const resume = () => { if (task && r.requireAI()) void perform(() => api(`/knowledge/${task.id}/resume`, { method: "POST", body: JSON.stringify({ retryFailed: true }) })); };
  const stale = !!current && (!!course?.knowledgeStale || current.documentIds.length !== selected.length || current.documentIds.some(id => !selected.includes(id)) || current.guide?.preset.id !== preset.id || current.guide?.preset.updatedAt !== preset.updatedAt);
  const elapsed = running ? (running.elapsedMs || 0) + Math.max(0, now - new Date(running.updatedAt || running.createdAt).getTime()) : task?.elapsedMs || 0;
  return { course, revisions, loading, busy, error, settings, changeSettings, presets, preset, choosePreset, history, setHistory, selectedHistory, setSelectedHistory, details, setDetails, record, recordLoading, recordError, setRecordId, activeRecordId, recordRevision, sessionOptions, documents, selected, pages, select, current, viewed, task, progress, building, model, readyToGenerate, stale, elapsed, start, stop, resume, adopt, resultVersion };
}
export type Overview = ReturnType<typeof useOverview>;
