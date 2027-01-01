import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { recentStudies, RecentViews } from "./readingCache.ts";
import { useReadingPosition } from "./useReadingPosition.ts";
import { defaultEffort, effortLabel, modelEfforts, selectedModel } from "../shared/ai.ts";
import {
  studyKey,
  pageRanges,
  type StudyPart,
  type StudyProgress,
  type StudySource,
  type StudyOrigin,
  type StudyView,
  type StudyExams,
} from "../shared/study-notes.ts";
import type { AISettings, Rect } from "../shared/types.ts";
import { api } from "./api.ts";
import { ModelSelect } from "./AIControls.tsx";
import { Icon } from "./controls.tsx";
import { subscribeLive } from "./liveEvents.ts";
import { StudyReview, StudyTimeline, ExamLinks } from "./StudyRevisions.tsx";
import { NotesPane } from "./NotesPane.tsx";
import type { NotesController } from "./useNotes.ts";
import type { Reader } from "./useReader.ts";
import { NoteArticle, PageLinks, PartHistory, savedDraft, SectionEditor, StudyBody } from "./StudyArticle.tsx";

function clock(ms: number) {
  const t = Math.floor(ms / 1000);
  return (t >= 60 ? Math.floor(t / 60) + " 分 " : "") + (t % 60) + " 秒";
}
function Origin({ origin }: { origin?: StudyOrigin }) {
  if (!origin) return null;
  return (
    <small className="study-origin" title={origin.title}>
      {origin.mode === "fork" ? "接续对话" : "按页参考对话"} · {origin.title}
    </small>
  );
}

function Progress({ p }: { p: StudyProgress }) {
  const [now, tick] = useState(Date.now);
  const live = p.live;
  const totalTokens = (p.tokens || 0) + (live?.tokens || 0);
  const starting = p.state === "working" && p.completed === 0;
  useEffect(() => {
    if (!p.started) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [p.started]);
  return (
    <div className="study-progress">
      <div className="study-row">
        <b role="status">{p.message}</b>
        <small>{clock(p.elapsed + Math.max(0, p.started ? now - p.started : 0))}</small>
      </div>
      <Origin origin={p.origin} />
      {!!p.examPapers && (
        <small>
          试卷 {p.examPapers} 份{p.examTopics ? " · 已核对 " + p.examTopics + " 个知识点" : ""}
          {p.examPagesRead ? " · 已查原卷 " + p.examPagesRead + " 页" : ""}
        </small>
      )}
      {live?.sentAt && (
        <div className="study-stream">
          <div>
            本批已提交 {live.pages.length} 页{!!live.images?.length && " · " + live.images.length + " 张原图"}
            {live.characters ? " · 已写 " + live.characters.toLocaleString() + " 字" : " · 等待正文"}
          </div>
          {live.heading && (
            <div className="study-drafting">
              草稿 · 第 {live.drafted} 节　{live.heading}
            </div>
          )}
          {!!live.tokens && (
            <small>
              本批 {live.tokens.toLocaleString()} Token
              {live.cached ? " · 其中缓存 " + live.cached.toLocaleString() : ""}
            </small>
          )}
        </div>
      )}
      <progress max={p.total} value={starting ? undefined : p.completed} aria-label="已整理页数" />
      <div className="study-row">
        <small>
          {starting
            ? "共 " + p.total + " 页 · 首批整理中"
            : "已整理 " + p.completed + "/" + p.total + " 页 · " + p.sections + " 节"}
        </small>
        {totalTokens > 0 && <small>累计 {totalTokens.toLocaleString()} Token</small>}
      </div>
      {!!p.missing.length && <p>第 {pageRanges(p.missing)} 页待核对，继续整理时只补读缺页。</p>}
    </div>
  );
}

type Props = {
  r: Reader;
  notes: NotesController;
  defaults: AISettings;
  wide: boolean;
  narrow: boolean;
  onWide: (wide: boolean) => void;
  onNavigate: () => void;
  active: boolean;
};
type Panel = "contents" | "generate" | "compare" | "model" | "timeline";
const clipTabs = new RecentViews<boolean>(24);
export function StudyPane({ r, notes, defaults, wide, narrow, onWide, onNavigate, active }: Props) {
  const scope = useMemo(
    () => ({ documentId: r.docId, courseId: r.courseId || undefined }),
    [r.docId, r.courseId],
  );
  const key = studyKey(scope);
  const [view, setView] = useState<StudyView | undefined>(() => recentStudies.get(key));
  const revision = useRef(0);
  const receive = useCallback(
    (next: StudyView) => {
      revision.current++;
      recentStudies.set(key, next);
      setView(next);
    },
    [key],
  );
  const navRef = useRef({ navigate: r.navigateSource, onNavigate });
  navRef.current = { navigate: r.navigateSource, onNavigate };
  const [offline, setOffline] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [clips, showClips] = useState(() => !!notes.selected || !!clipTabs.get(key));
  useEffect(() => clipTabs.set(key, clips), [key, clips]);
  const [panel, setPanel] = useState<Panel>();
  const [editing, edit] = useState(""),
    [history, showHistory] = useState("");
  const [targets, setTargets] = useState<string[]>([]);
  const [supplement, setSupplement] = useState(false);
  const [requirements, request] = useState<string>();
  const [source, setSource] = useState<StudySource | null>();
  const [reuse, setReuse] = useState(true);
  const [configured, setSettings] = useState<AISettings>();
  const [notice, tell] = useState("");
  const [exams, setExams] = useState<StudyExams | null>();
  const [examPreference, setExamPreference] = useState<boolean>();
  const useExams = examPreference ?? view?.useExams ?? true;
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => tell(""), 4400);
    return () => clearTimeout(t);
  }, [notice]);
  const examRevision = r.course?.knowledgeRevisionId;
  const stale = r.course?.knowledgeStale;
  const selectedFiles = r.course?.selectedDocumentIds.join(",");
  useEffect(() => {
    if (!scope.courseId || !examRevision || stale) {
      setExams(null);
      return;
    }
    const controller = new AbortController();
    const query = new URLSearchParams({ documentId: scope.documentId, courseId: scope.courseId });
    api<StudyExams | null>("/study/exams?" + query, { signal: controller.signal })
      .then((v) => {
        if (!controller.signal.aborted) setExams(v);
      })
      .catch(() => {
        if (!controller.signal.aborted) setExams(null);
      });
    return () => controller.abort();
  }, [scope, examRevision, stale, selectedFiles, view?.snapshot]);
  const [confirmDrop, askDrop] = useState(false);
  const [font, setFont] = useState(() =>
    Math.min(23, Math.max(13, Number(localStorage.getItem("study-font")) || 16)),
  );
  const scroll = useRef<HTMLDivElement>(null);
  const posKey = "study-position:" + key;
  const [current, setCurrent] = useState("");
  const parts = view?.parts || [],
    p = view?.progress;
  const first = !parts.length && !p;
  const activeClips = clips || !!notes.selected;
  const settings = configured || view?.settings || defaults;
  const model = selectedModel(r.models, settings, r.ai.config?.preferences.defaultConnectionId);
  const efforts = model ? modelEfforts(model) : [];
  const effectiveSettings = {
    connectionId: model?.connectionId || settings.connectionId,
    model: model?.model,
    reasoningEffort: efforts.includes(settings.reasoningEffort || "")
      ? settings.reasoningEffort
      : defaultEffort(model),
  };
  const name = r.doc?.name || "当前课件";
  const showSource = active && !activeClips && !!view && (first || panel === "generate");
  const recent = r.turns.at(-1);
  useEffect(() => {
    if (!showSource) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ documentId: scope.documentId });
    if (scope.courseId) query.set("courseId", scope.courseId);
    if (r.conversationId) query.set("conversationId", r.conversationId);
    setSource(undefined);
    api<StudySource | null>("/study/context?" + query, { signal: controller.signal })
      .then((next) => {
        if (!controller.signal.aborted) setSource(next);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSource(undefined);
      });
    return () => controller.abort();
  }, [showSource, scope, r.conversationId, recent?.id, recent?.state]);
  const load = useCallback(async () => {
    const query = new URLSearchParams({
      documentId: scope.documentId,
      ...(scope.courseId ? { courseId: scope.courseId } : {}),
    });
    const ticket = ++revision.current;
    const next = await api<StudyView>("/study?" + query);
    if (ticket === revision.current) receive(next);
  }, [scope, receive]);
  useEffect(() => {
    let alive = true,
      received = false;
    const off = subscribeLive("/api/study/" + key, {
      message: (data: StudyView) => {
        received = true;
        setOffline(false);
        receive(data);
      },
      error: () => setOffline(true),
    });
    const fallback = setTimeout(() => {
      if (alive && !received) void load().catch((e) => setError(e.message));
    }, 900);
    return () => {
      alive = false;
      revision.current++;
      off();
      clearTimeout(fallback);
    };
  }, [key, load, receive]);
  useEffect(() => {
    if (!active || !offline) return;
    const interval = setInterval(() => void load().catch(() => {}), 2500);
    return () => clearInterval(interval);
  }, [offline, active, load]);
  useEffect(() => {
    if (notes.selected) showClips(true);
  }, [notes.selected]);
  useEffect(() => {
    askDrop(false);
  }, [p?.id]);
  useEffect(() => {
    if (p?.state === "review" && !editing && sessionStorage.getItem("study-later:" + key) !== p.id)
      setPanel("compare");
  }, [p?.state, p?.id]);
  useEffect(() => {
    if (!p && (panel === "compare" || panel === "model")) setPanel(undefined);
  }, [p, panel]);

  const review = panel === "compare" && p?.state === "review";
  const timeline = panel === "timeline" && !!parts.length;
  const { capture, goToSection } = useReadingPosition({
    root: scroll,
    key: posKey,
    active:
      active && !activeClips && !review && !timeline && !editing && !!(parts.length || view?.preview.length),
    layout: wide + ":" + font + ":" + !!parts.length,
    onSection: setCurrent,
  });
  const go = (id: string) => {
    goToSection(id);
    if (!wide) setPanel(undefined);
  };
  const navigate = useCallback(
    (page: number, documentId?: string, rect?: Rect, rects?: Rect[]) => {
      capture();
      navRef.current.navigate(page, documentId, rect, rects);
      navRef.current.onNavigate();
    },
    [capture],
  );
  const send = async (path: string, body: object, method = "POST") => {
    setBusy(true);
    setError("");
    try {
      const response = await api("/study/" + path, { method, body: JSON.stringify({ ...scope, ...body }) });
      if (offline) await load();
      return response;
    } finally {
      setBusy(false);
    }
  };
  const act = async (action: string, extra: object = {}) => {
    if (!p) return;
    try {
      const result = await send("action", { id: p.id, action, ...extra });
      if (action === "accept") {
        if (result.remaining) return;
        tell("新稿已采纳，原文已存入笔记历史");
      } else if (action === "archive") tell("待采纳稿已存入笔记历史");
      setPanel(undefined);
      askDrop(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const manage = async (path: "restore" | "reopen", id: string) => {
    try {
      await send(path, path === "reopen" ? { id } : { version: id, current: view!.snapshot });
      setPanel(path === "reopen" ? "compare" : undefined);
      if (path === "restore") tell("已恢复整篇，之前的正文仍保存在历史中");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const toggle = (next: Panel) => setPanel((old) => (old === next ? undefined : next));
  const generate = (ids: string[], fill = false) => {
    tell("");
    setError("");
    showHistory("");
    setTargets(ids);
    setSupplement(fill);
    request(view?.request || "");
    setPanel("generate");
  };
  const start = async () => {
    if (!model || busy) return;
    try {
      await send("start", {
        conversationId: r.conversationId || undefined,
        independent: !reuse,
        useExams,
        sections: targets,
        supplement,
        request: requirements || "",
        settings: effectiveSettings,
      });
      setPanel(undefined);
      request(undefined);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const fontStep = (step: number) => {
    capture();
    const n = Math.max(13, Math.min(23, font + step));
    setFont(n);
    localStorage.setItem("study-font", String(n));
  };
  const picker = (
    <div className="study-model">
      <ModelSelect models={r.models} value={settings} ai={r.ai} onChange={setSettings} />
      <label>
        思考强度
        <select
          disabled={!efforts.length}
          aria-label="笔记思考强度"
          value={effectiveSettings.reasoningEffort || ""}
          onChange={(e) => setSettings({ ...settings, reasoningEffort: e.target.value })}
        >
          {!efforts.length && <option value="">默认</option>}
          {efforts.map((v) => (
            <option key={v} value={v}>
              {effortLabel(v)}
            </option>
          ))}
        </select>
      </label>
      {model && model.capabilities?.vision !== true && (
        <small>此模型仅读取文字。含图表的页面会标记为待核对。</small>
      )}
      {!model && (
        <button onClick={() => window.dispatchEvent(new CustomEvent("pointer:connect"))}>
          配置 AI 连接 ↗
        </button>
      )}
    </div>
  );
  const composer = (
    <div className="study-composer">
      {!first && (
        <div className="study-row">
          <strong>{supplement ? "补读待核对页" : targets.length === 1 ? "更新本节" : "更新主笔记"}</strong>
          <span className="flex-space" />
          <button onClick={() => setPanel(undefined)}>取消</button>
        </div>
      )}
      {!first && !supplement && (
        <small>
          {targets.length === 1
            ? parts.find((s) => s.id === targets[0])?.title
            : "共 " + targets.length + " 节"}{" "}
          · 新稿可全部或逐节采纳
        </small>
      )}
      <label className="study-requirements">
        整理要求 <small>选填</small>
        <textarea
          aria-label="笔记整理要求"
          rows={3}
          maxLength={2400}
          value={requirements || ""}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) void start();
          }}
          onChange={(e) => request(e.target.value)}
          placeholder={
            first ? "例如，重点写清易混概念，保留公式的适用条件。" : "例如，把过程压成一行，补上关键条件。"
          }
        />
      </label>
      {source !== null && (
        <label
          className="study-reuse"
          title={source ? source.title + " · 仅在笔记中整理，原对话保持不变" : undefined}
        >
          <input type="checkbox" checked={reuse} onChange={(e) => setReuse(e.target.checked)} />
          <span>{source ? (source.current ? "沿用当前对话" : "沿用最近对话") : "沿用本课件的对话"}</span>
          {source && <small>{source.title}</small>}
        </label>
      )}
      {exams && (
        <label className="study-reuse" title="逐个知识点核对各卷题目，同一卷计一次。核实后标注考频，按重要性和考法调整详略。">
          <input type="checkbox" checked={useExams} onChange={(e) => setExamPreference(e.target.checked)} />
          <span>逐卷核对考频</span>
          <small>
            {exams.papers} 份试卷 · {exams.questions} 条记录
          </small>
        </label>
      )}
      {!exams && scope.courseId && /考频|试卷|真题/.test(requirements || "") && (
        <small>{stale ? "请先更新课程总览，核对最新试卷。" : "当前总览暂无可引用的试题索引。"}</small>
      )}
      {picker}
      <button className="primary study-start" disabled={!model || busy} onClick={start}>
        <Icon name="edit" size={16} />
        {first ? "生成笔记" : supplement ? "开始补读" : "生成修改建议"}
      </button>
    </div>
  );
  const contents = (
    <nav className="study-contents" aria-label="笔记目录">
      {parts.map((s) => (
        <button
          key={s.id}
          aria-current={s.id === (current || parts[0]?.id) ? "location" : undefined}
          onClick={() => go(s.id)}
        >
          {s.title}
        </button>
      ))}
    </nav>
  );
  return (
    <section
      aria-label="课件笔记"
      className={"study" + (wide ? " study-wide" : "")}
      style={{ "--study-font": font + "px" } as CSSProperties}
    >
      <div className="study-tools">
        <button
          aria-pressed={!activeClips}
          onClick={() => {
            showClips(false);
            notes.setSelected("", false);
            notes.setDeleted(false);
          }}
        >
          主笔记
        </button>
        <button
          aria-pressed={activeClips}
          onClick={() => {
            capture();
            showClips(true);
          }}
        >
          我的摘录
        </button>
        <span className="flex-space" />
        {!activeClips && !!parts.length && (
          <>
            <button
              title="笔记历史"
              aria-label="笔记历史"
              disabled={!!editing}
              aria-pressed={timeline}
              onClick={() => {
                capture();
                showHistory("");
                toggle("timeline");
              }}
            >
              <Icon name="history" size={17} />
            </button>
            <button
              disabled={!!editing || review || timeline}
              title="笔记目录"
              aria-label="笔记目录"
              aria-pressed={panel === "contents"}
              onClick={() => toggle("contents")}
            >
              <Icon name="list" size={17} />
            </button>
            <button
              className="study-type"
              aria-label="减小字号"
              disabled={font <= 13}
              onClick={() => fontStep(-1)}
            >
              A−
            </button>
            <button
              className="study-type"
              aria-label="增大字号"
              disabled={font >= 23}
              onClick={() => fontStep(1)}
            >
              A+
            </button>
          </>
        )}
        {!activeClips && !narrow && (
          <button
            aria-label={wide ? "对照课件" : "展开笔记"}
            title={wide ? "对照课件" : "展开笔记"}
            onClick={() => {
              capture();
              onWide(!wide);
            }}
          >
            <Icon name={wide ? "collapse" : "expand"} size={16} />
            {wide && "对照课件"}
          </button>
        )}
        {activeClips && wide && <button onClick={() => onWide(false)}>对照课件</button>}
      </div>
      {activeClips && <NotesPane r={r} notes={notes} onNavigate={onNavigate} />}
      <div className="study-work" hidden={activeClips}>
        {error && (
          <div className="study-warning" role="alert">
            {error}{" "}
            <button
              onClick={() => {
                setError("");
                void load().catch((e) => setError(e.message));
              }}
            >
              重新载入
            </button>
          </div>
        )}
        {offline && <small className="study-disconnected">连接中断，正在重新连接…</small>}
        {!view && !error && <p className="muted study-loading">正在打开笔记…</p>}
        {view && first && (
          <div className="study-scroll">
            <div className="study-empty">
              <div className="study-bookmark">
                <Icon name="edit" size={22} />
              </div>
              <small>当前课件 · {r.doc?.pages} 页</small>
              <h2>{name}</h2>
              <p>按课件顺序整理定义、关键步骤和公式，点页码就能回看原文。</p>
              {composer}
            </div>
          </div>
        )}
        {notice && !p && !timeline && !editing && (
          <div className="study-notice" role="status">
            <Icon name="check" size={15} />
            <span>{notice}</span>
            <button
              onClick={() => {
                tell("");
                setPanel("timeline");
              }}
            >
              查看历史
            </button>
            <button aria-label="关闭提示" onClick={() => tell("")}>
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        {p?.state === "review" && !review && !timeline && (
          <div className="study-row pending-strip">
            <strong>{view?.proposals.length} 节待采纳</strong>
            <span className="flex-space" />
            <button disabled={busy} onClick={() => act("archive")}>
              存入历史
            </button>
            <button
              className="primary"
              disabled={!!editing}
              onClick={() => {
                sessionStorage.removeItem("study-later:" + key);
                setPanel("compare");
              }}
            >
              查看新稿
            </button>
          </div>
        )}
        {p && p.state !== "review" && !timeline && (
          <div className="study-task">
            <Progress p={p} />
            <div className="study-row">
              {p.state === "working" ? (
                <button disabled={busy} onClick={() => act("stop")}>
                  停止整理
                </button>
              ) : confirmDrop ? (
                <>
                  <span>放弃本次{p.updating ? "修改" : "草稿"}？</span>
                  <button onClick={() => askDrop(false)}>取消</button>
                  <button disabled={busy} onClick={() => act("discard")}>
                    确认放弃
                  </button>
                </>
              ) : (
                <>
                  <button onClick={() => askDrop(true)}>放弃{p.updating ? "修改" : "草稿"}</button>
                  <span className="flex-space" />
                  {p.state === "partial" && !!view?.preview.length && (
                    <button disabled={busy} onClick={() => act("keep")}>
                      保留已完成
                    </button>
                  )}
                  <button onClick={() => toggle("model")}>模型</button>
                  <button
                    className="primary"
                    disabled={busy || !model}
                    onClick={() => act("continue", { settings: effectiveSettings })}
                  >
                    {p.state === "partial" ? "补读" : "继续整理"}
                  </button>
                </>
              )}
            </div>
            {panel === "model" && picker}
          </div>
        )}
        {timeline && view && (
          <StudyTimeline
            key={view.snapshot}
            scope={scope}
            view={view}
            busy={busy}
            navigate={navigate}
            close={() => setPanel(undefined)}
            restore={(id) => manage("restore", id)}
            reopen={(id) => manage("reopen", id)}
          />
        )}
        {review && view && p && (
          <StudyReview
            key={p.id}
            view={view}
            busy={busy}
            navigate={navigate}
            close={() => {
              sessionStorage.setItem("study-later:" + key, p.id);
              setPanel(undefined);
            }}
            accept={(choices) => act("accept", { choices })}
            archive={() => act("archive")}
          />
        )}
        {!!parts.length && !review && panel === "generate" && !p && (
          <div className="study-config">{composer}</div>
        )}
        {view && !first && !review && !timeline && (
          <div className={"study-layout" + (panel === "contents" ? " with-contents" : "")}>
            {panel === "contents" && contents}
            <div className="study-scroll" ref={scroll} data-position={posKey}>
              <NoteArticle reader={r} parts={parts} className="study-paper">
                {!!parts.length && (
                  <div className="study-doc" data-no-pick="">
                    <h2>{name}</h2>
                    <div className="study-row">
                      <small>
                        {parts.length} 节{view.elapsed ? " · " + clock(view.elapsed) : ""}
                        {view.tokens !== undefined ? " · " + view.tokens.toLocaleString() + " Token" : ""}
                      </small>
                      {!p && !editing && (
                        <button onClick={() => generate(parts.map((s) => s.id))}>
                          <Icon name="retry" size={14} />
                          更新笔记
                        </button>
                      )}
                    </div>
                    {!p && <Origin origin={view.origin} />}
                    {!p && view.examUse && (
                      <small className="study-origin">
                        上次整理 · {view.examUse.papers} 份试卷
                        {view.examUse.topics ? " · 已核对 " + view.examUse.topics + " 个知识点" : ""}
                        {view.examUse.pages ? " · 查阅原卷 " + view.examUse.pages + " 页" : ""}
                      </small>
                    )}
                    {!!view.missing.length && !p && (
                      <div className="study-warning">
                        第 {pageRanges(view.missing)} 页待核对{" "}
                        <button onClick={() => generate([], true)}>单独补读</button>
                      </div>
                    )}
                  </div>
                )}
                {parts.map((s) => (
                  <section
                    className="study-part"
                    key={s.id}
                    data-study-section={s.id}
                    data-study-page={s.pages[0]}
                  >
                    {editing === s.id ? (
                      <SectionEditor
                        part={s}
                        notes={notes.notes}
                        onSave={(d) => send(s.id, d, "PATCH")}
                        onClose={() => edit("")}
                      />
                    ) : (
                      <>
                        <div className="study-heading">
                          <h2>{s.title}</h2>
                        </div>
                        <StudyBody content={s} clips={s.clips} navigate={navigate} />
                        {exams && <ExamLinks exams={exams} id={s.id} r={r} navigate={navigate} />}
                        <div className="study-row study-actions" data-no-pick="">
                          <PageLinks pages={s.pages} scope={scope} name={name} navigate={navigate} />
                          <span className="flex-space" />
                          <button
                            disabled={!!editing}
                            onClick={() => {
                              showHistory("");
                              setPanel(undefined);
                              edit(s.id);
                            }}
                          >
                            <Icon name="edit" size={14} />
                            {savedDraft(s) ? "继续编辑" : "编辑"}
                          </button>
                          {!p && (
                            <button disabled={!!editing} onClick={() => generate([s.id])}>
                              更新本节
                            </button>
                          )}
                          <button
                            aria-label={"历史版本 " + s.title}
                            title="历史版本"
                            aria-pressed={history === s.id}
                            disabled={!!editing || !!savedDraft(s)}
                            onClick={() => showHistory(history === s.id ? "" : s.id)}
                          >
                            <Icon name="history" size={15} />
                          </button>
                        </div>
                        {history === s.id && (
                          <PartHistory
                            part={s}
                            scope={scope}
                            navigate={navigate}
                            onClose={() => showHistory("")}
                            onRestore={(v) => send(s.id, { version: s.version, restore: v }, "PATCH")}
                          />
                        )}
                      </>
                    )}
                  </section>
                ))}
                {view.preview.map((s, i) => (
                  <section
                    className="study-part"
                    key={"preview-" + i}
                    data-study-section={"preview-" + i}
                    data-study-page={s.pages[0]}
                  >
                    <h2>{s.title}</h2>
                    <StudyBody content={s} navigate={navigate} />
                    <PageLinks pages={s.pages} scope={scope} name={name} navigate={navigate} />
                  </section>
                ))}
                {!parts.length && !view.preview.length && p?.state === "working" && (
                  <div className="study-preparing">
                    <h2>{name}</h2>
                    <p>整理完的小节会依次出现在这里。</p>
                  </div>
                )}
              </NoteArticle>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
