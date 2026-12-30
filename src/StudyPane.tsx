import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { defaultEffort, effortLabel, modelEfforts, selectedModel } from "../shared/ai.ts";
import {
  studyKey,
  pageRanges,
  type StudyPart,
  type StudyProgress,
  type StudySource,
  type StudyOrigin,
  type StudyView,
} from "../shared/study-notes.ts";
import type { AISettings, Rect } from "../shared/types.ts";
import { api } from "./api.ts";
import { ModelSelect } from "./AIControls.tsx";
import { Icon } from "./controls.tsx";
import { subscribeLive } from "./liveEvents.ts";
import { NotesPane } from "./NotesPane.tsx";
import type { NotesController } from "./useNotes.ts";
import type { Reader } from "./useReader.ts";
import { DiffText, PageLinks, PartHistory, savedDraft, SectionEditor, StudyBody } from "./StudyArticle.tsx";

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
type Panel = "contents" | "generate" | "compare" | "model";
type Choice = "skip" | "merge" | "replace";
interface Position {
  id: string;
  item: number;
  offset: number;
}

function readPosition(key: string): Position | undefined {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") || undefined;
  } catch {
    return;
  }
}

export function StudyPane({ r, notes, defaults, wide, narrow, onWide, onNavigate, active }: Props) {
  const scope = useMemo(
    () => ({ documentId: r.docId, courseId: r.courseId || undefined }),
    [r.docId, r.courseId],
  );
  const key = studyKey(scope);
  const [view, setView] = useState<StudyView>();
  const navRef = useRef({ navigate: r.navigateSource, onNavigate });
  navRef.current = { navigate: r.navigateSource, onNavigate };
  const [offline, setOffline] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [clips, showClips] = useState(!!notes.selected);
  const [panel, setPanel] = useState<Panel>();
  const [editing, edit] = useState(""),
    [history, showHistory] = useState("");
  const [targets, setTargets] = useState<string[]>([]);
  const [supplement, setSupplement] = useState(false);
  const [requirements, request] = useState<string>();
  const [source, setSource] = useState<StudySource | null>();
  const [reuse, setReuse] = useState(true);
  const [configured, setSettings] = useState<AISettings>();
  const [choices, choose] = useState<Record<string, { choice: Choice; version: string }>>({});
  const [confirmDrop, askDrop] = useState(false);
  const [font, setFont] = useState(() =>
    Math.min(23, Math.max(13, Number(localStorage.getItem("study-font")) || 16)),
  );
  const scroll = useRef<HTMLDivElement>(null);
  const posKey = "study-position:" + key;
  const pos = useRef<Position | undefined>(undefined);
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
    const next = await api<StudyView>("/study?" + query);
    setView(next);
  }, [scope]);
  useEffect(() => {
    if (!active) return;
    let alive = true,
      received = false;
    const off = subscribeLive("/api/study/" + key, {
      message: (data: StudyView) => {
        received = true;
        setOffline(false);
        setView(data);
      },
      error: () => setOffline(true),
    });
    const fallback = setTimeout(() => {
      if (alive && !received) void load().catch((e) => setError(e.message));
    }, 900);
    return () => {
      alive = false;
      off();
      clearTimeout(fallback);
    };
  }, [active, key, load]);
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
    choose({});
  }, [p?.id]);
  useEffect(() => {
    if (p?.state === "review" && !editing) setPanel("compare");
  }, [p?.state]);
  useEffect(() => {
    if (!p && (panel === "compare" || panel === "model")) setPanel(undefined);
  }, [p, panel]);

  const capture = useCallback(() => {
    const root = scroll.current;
    if (!root?.clientHeight) return;
    const top = root.getBoundingClientRect().top;
    const sections = Array.from(root.querySelectorAll<HTMLElement>("[data-study-section]"));
    let lo = 0,
      hi = sections.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sections[mid].getBoundingClientRect().bottom > top + 12) hi = mid;
      else lo = mid + 1;
    }
    const node = sections[lo];
    if (!node) return;
    const blocks = Array.from(
      node.querySelectorAll<HTMLElement>(
        ".study-copy > p,.study-copy > h3,.study-copy > ol > li,.study-copy > ul > li",
      ),
    );
    const index =
      node.getBoundingClientRect().top > top - 12
        ? -1
        : blocks.findIndex((el) => el.getBoundingClientRect().bottom > top + 6);
    const anchor = blocks[index] || node;
    const id = node.dataset.studySection!;
    pos.current = { id, item: index, offset: anchor.getBoundingClientRect().top - top };
    setCurrent(id);
  }, []);
  const restore = useCallback(() => {
    const root = scroll.current,
      saved = pos.current || readPosition(posKey);
    if (!root?.clientHeight || !saved) return;
    const node = Array.from(root.querySelectorAll<HTMLElement>("[data-study-section]")).find(
      (n) => n.dataset.studySection === saved.id,
    );
    if (!node) return;
    const el =
      node.querySelectorAll<HTMLElement>(
        ".study-copy > p,.study-copy > h3,.study-copy > ol > li,.study-copy > ul > li",
      )[saved.item] || node;
    root.scrollTop += el.getBoundingClientRect().top - root.getBoundingClientRect().top - saved.offset;
    setCurrent(saved.id);
  }, [posKey]);
  useLayoutEffect(() => {
    if (active && !activeClips && parts.length && !editing) restore();
  }, [wide, font, active, activeClips, !!parts.length, restore]);
  useEffect(() => {
    const root = scroll.current;
    if (!root || !parts.length || activeClips || !active) return;
    let frame = 0,
      timer: ReturnType<typeof setTimeout>;
    const remember = () => {
      if (pos.current)
        try {
          localStorage.setItem(posKey, JSON.stringify(pos.current));
        } catch {}
    };
    const moved = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          capture();
        });
      clearTimeout(timer);
      timer = setTimeout(remember, 350);
    };
    root.addEventListener("scroll", moved, { passive: true });
    return () => {
      root.removeEventListener("scroll", moved);
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      remember();
    };
  }, [!!parts.length, activeClips, active, capture, posKey]);
  const go = (id: string) => {
    if (!wide) setPanel(undefined);
    setCurrent(id);
    requestAnimationFrame(() =>
      scroll.current
        ?.querySelector<HTMLElement>('[data-study-section="' + id + '"]')
        ?.scrollIntoView({ block: "start" }),
    );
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
      await api("/study/" + path, { method, body: JSON.stringify({ ...scope, ...body }) });
      if (offline) await load();
    } finally {
      setBusy(false);
    }
  };
  const act = async (action: string, extra: object = {}) => {
    if (!p) return;
    try {
      await send("action", { id: p.id, action, ...extra });
      setPanel(undefined);
      askDrop(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const toggle = (next: Panel) => setPanel((old) => (old === next ? undefined : next));
  const generate = (ids: string[], fill = false) => {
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
          · 生成后逐节确认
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
  const selected =
    view?.proposals.flatMap((q) => {
      const select = choices[q.id];
      return select && select.version === q.version && select.choice !== "skip"
        ? [{ id: q.id, ...select }]
        : [];
    }) || [];
  const review = panel === "compare" && p?.state === "review";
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
            notes.setSelected("");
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
        {p && (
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
                  {p.state === "review" ? (
                    <button className="primary" disabled={!!editing} onClick={() => toggle("compare")}>
                      {review ? "返回正文" : "查看修改"}
                    </button>
                  ) : (
                    <>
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
                </>
              )}
            </div>
            {panel === "model" && picker}
          </div>
        )}
        {review && (
          <div className="study-review">
            <div className="study-scroll">
              {view?.proposals.map((q) => {
                const part = parts.find((s) => s.id === q.id)!;
                const choice = choices[q.id]?.version === q.version ? choices[q.id].choice : "skip";
                const draft = savedDraft(part);
                return (
                  <section key={q.id}>
                    <h3>{part.title}</h3>
                    {draft && <p className="study-warning">有本机草稿，请先返回正文保存或取消编辑。</p>}
                    {q.conflict && <p className="study-warning">这节有重叠修改。合并时保留你改过的行。</p>}
                    <DiffText before={part.text} after={q.suggested.text} />
                    <div className="study-row">
                      <select
                        aria-label={part.title + " 处理方式"}
                        disabled={!!draft}
                        value={choice}
                        onChange={(e) =>
                          choose({
                            ...choices,
                            [q.id]: { version: q.version, choice: e.target.value as Choice },
                          })
                        }
                      >
                        <option value="skip">保留原文</option>
                        <option value="merge">合并，保留手改</option>
                        <option value="replace">采用建议稿，保留摘录</option>
                      </select>
                    </div>
                    {choice === "merge" && (
                      <StudyBody content={q.merged} clips={part.clips} navigate={navigate} />
                    )}
                  </section>
                );
              })}
            </div>
            <div className="study-row study-confirm">
              <small>其余小节保留原文</small>
              <button
                className="primary"
                disabled={
                  !selected.length ||
                  busy ||
                  selected.some((s) => !!savedDraft(parts.find((x) => x.id === s.id)!))
                }
                onClick={() => act("accept", { choices: selected })}
              >
                采纳 {selected.length} 节
              </button>
            </div>
          </div>
        )}
        {!!parts.length && !review && panel === "generate" && !p && (
          <div className="study-config">{composer}</div>
        )}
        {view && !first && !review && (
          <div className={"study-layout" + (panel === "contents" ? " with-contents" : "")}>
            {panel === "contents" && contents}
            <div className="study-scroll" ref={scroll}>
              <div className="study-paper">
                {!!parts.length && (
                  <div className="study-doc">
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
                    {!!view.missing.length && !p && (
                      <div className="study-warning">
                        第 {pageRanges(view.missing)} 页待核对{" "}
                        <button onClick={() => generate([], true)}>单独补读</button>
                      </div>
                    )}
                  </div>
                )}
                {parts.map((s) => (
                  <section className="study-part" key={s.id} data-study-section={s.id}>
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
                        <div className="study-row study-actions">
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
                  <section className="study-part" key={"preview-" + i}>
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
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
