import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Reader } from "./useReader.ts";
import type { Overview } from "./useOverview.ts";
import type { KnowledgeRevision, Source, Turn } from "../shared/types.ts";
import { guideSections } from "../shared/guide-view.ts";
import { RichAnswer } from "./RichAnswer.tsx";
import { Icon } from "./controls.tsx";
import { GuidePromptPreview } from "./GuidePresetEditor.tsx";
import { useGuideChat } from "./useGuideChat.ts";
import { aiErrorMessage } from "../shared/ai-errors.ts";
import { GuideStatus, GuideTokens, ReviewLog, reviewLabel } from "./GuideProgress.tsx";
import { InspectSource } from "./chat/Citation.tsx";
import { GuideText, jumpTo, useLocation } from "./GuideText.tsx";
import { GuideInput, GuideModelControls, Dialogue } from "./GuideDiscussion.tsx";
import { GuideChanges, GuideSearch, SourcePanel, type GuideHit } from "./GuidePanels.tsx";
import { OverviewSources } from "./OverviewSources.tsx";
import type { useNotes } from "./useNotes.ts";
import "./overview.css";
import "./guide-reader.css";

const duration = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const dateLabel = (date: string) =>
  new Date(date).toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const labels = {
  chat: "对话",
  source: "引用来源",
  compare: "版本对照",
  generate: "更新总览",
  task: "生成进度",
  records: "执行详情",
  versions: "总览版本",
};
type Pane = keyof typeof labels;
type Nav = "目录" | "资料" | "对话";

export function OverviewWorkspace({
  r,
  overview: o,
  onCreate,
  sourcesVisible,
  onOpenSources,
  onNavigate,
  saveNote,
}: {
  r: Reader;
  overview: Overview;
  onCreate: () => void;
  sourcesVisible: boolean;
  onOpenSources: () => void;
  onNavigate: () => void;
  saveNote: ReturnType<typeof useNotes>["create"];
}) {
  const course = o.course,
    key = course?.id || "";
  const view = o.viewed,
    current = o.current;
  const [pane, setPane] = useState<Pane | undefined>(() =>
    localStorage.getItem("guide-panel:" + key) === "chat" ? "chat" : undefined,
  );
  const [nav, tab] = useState<Nav>("目录"),
    [query, search] = useState(""),
    [selected, highlight] = useState("");
  const c = useGuideChat(r, o, pane === "chat" || nav === "对话");
  const [sidebar, setSidebar] = useState<HTMLElement | null>(null);
  const [expanded, expand] = useState(false),
    [pinsOnly, showPins] = useState(false);
  const [source, pick] = useState<Source>(),
    back = useRef<Pane | undefined>(undefined),
    origin = useRef<HTMLButtonElement | null>(null);
  const [location, locate] = useState<{ anchor: string; query: string }>(),
    [hit, chooseHit] = useState<GuideHit & { query: string }>();
  const [stars, setStars] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("guide-stars:" + key) || "[]");
    } catch {
      return [];
    }
  });
  const [notice, message] = useState("");
  const input = useRef<HTMLTextAreaElement>(null),
    filter = useRef<HTMLInputElement>(null);
  const sections = useMemo(() => guideSections(view?.summary || ""), [view?.summary]);
  const doc = useLocation("doc:" + key + ":" + view?.id, !!view?.summary, highlight);
  const visibleNav = nav === "目录" && !view?.summary ? "资料" : nav;
  const ready = !!view?.summary;
  const preview = ready && view?.state !== "completed";
  const reviewing = o.task?.phase === "reviewing" && o.task.state !== "completed";
  const review = reviewing ? o.progress?.review || o.task?.review : undefined;
  const canPreview = !!(reviewing && o.task?.summary);
  const statusTitle = review ? reviewLabel(review) : undefined;
  const show = (p?: Pane) => {
    c.setGenerating(p === "generate");
    o.setDetails(p === "records");
    setPane(p);
    expand(false);
    localStorage.setItem("guide-panel:" + key, p === "chat" ? "chat" : "");
  };
  const close = () => {
    const prev = pane === "source" ? back.current : undefined;
    show(prev);
    if (pane === "source")
      requestAnimationFrame(() => {
        if (origin.current?.isConnected) origin.current.focus({ preventScroll: true });
        else doc.current?.focus({ preventScroll: true });
      });
  };
  const activePane = useRef(pane);
  activePane.current = pane;
  const inspect = useCallback((s: Source, button: HTMLButtonElement) => {
    origin.current = button;
    if (activePane.current !== "source") back.current = activePane.current;
    setPane("source");
    pick(s);
  }, []);
  const focus = () => requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  const attach = (text: string, id?: string) => {
    if (id && id === view?.id && preview) {
      message("审稿结束或保留此稿后，即可基于这份总览提问。");
      return;
    }
    c.attach(text, id);
    show("chat");
    focus();
  };
  const openVersion = (v: KnowledgeRevision) => {
    o.setSelectedHistory(v.id);
    o.setHistory(v.id !== current?.id);
    show(v.state === "completed" && v.id !== current?.id && current ? "compare" : undefined);
  };
  const keepDraft = async () => {
    const kept = await o.keep();
    if (!kept) return;
    o.setSelectedHistory(kept.id);
    o.setHistory(kept.publication === "draft");
    show(kept.publication === "draft" && current ? "compare" : undefined);
    message(kept.publication === "draft" ? "已保留新稿，可对照后采用" : "已保留当前稿");
  };
  const askHere = () => {
    if (view && view.id !== c.revision?.id) c.newConversation(view.id);
    show("chat");
    focus();
  };
  const note = async (t: Turn) => {
    try {
      await saveNote({ originKind: "turn", turnId: t.id });
      message("已存为课程笔记");
    } catch (e) {
      message((e as Error).message);
    }
  };
  const act = (name: string, t: Turn) => {
    if (name === "version") {
      const v = o.revisions.find((v) => v.id === t.guideRevisionId);
      if (v) openVersion(v);
    }
    if (name === "note") void note(t);
    if (name === "copyError") message("复制失败，请选中文字后复制");
    if (name === "star") {
      const next = stars.includes(t.id) ? stars.filter((id) => id !== t.id) : stars.concat(t.id);
      setStars(next);
      localStorage.setItem("guide-stars:" + key, JSON.stringify(next));
    }
    if (name === "resume") void c.resume(t);
    if (name === "retry" || name === "after" || name === "edit") void c.branch(t, name).then(focus);
  };
  const adopt = async (v: KnowledgeRevision, section?: string) => {
    const result = await o.adopt(v, section);
    if (!result) return;
    o.setHistory(false);
    show();
    c.newConversation(result.id);
    message(section ? "本节已更新，旧稿保留在版本中" : "已采用该版本，旧稿保留在版本中");
  };
  const openNav = (mode: Nav, find = false) => {
    tab(mode);
    search("");
    onOpenSources();
    if (find) requestAnimationFrame(() => requestAnimationFrame(() => filter.current?.focus()));
  };
  const seek = (i: number) => {
    if (doc.current && view) jumpTo(doc.current, view.id + "-" + i, 0, query);
    if (expanded || (doc.current?.parentElement?.clientWidth || 0) < 951) show();
    onNavigate();
  };
  useEffect(()=>{
    const restore=()=>{
      const name="guide-return:"+key;
      const stored=sessionStorage.getItem(name);
      if(!stored || o.loading || c.loading)return;
      sessionStorage.removeItem(name);
      const target=JSON.parse(stored);
      if(target.chat && c.conversations.some(v=>v.id===target.chat)){
        c.select(target.chat); show("chat");
        locate({anchor:target.anchor||"question-"+target.turn,query:target.query});
      }else{
        const version=o.revisions.find(v=>v.id===target.revision);
        if(!version){message("原版本已移除");return}
        o.setSelectedHistory(version.id);o.setHistory(version.id!==o.current?.id);show();
        requestAnimationFrame(()=>{if(doc.current)jumpTo(doc.current,target.anchor||version.id+"-0",0,target.query)});
      }
    };
    restore();
    window.addEventListener("guide:return",restore);
    return ()=>window.removeEventListener("guide:return",restore);
  });
  const goChat = (id: string, hit?: GuideHit) => {
    c.select(id);
    locate(undefined);
    chooseHit(hit ? { ...hit, query } : undefined);
    show("chat");
    onNavigate();
  };
  useEffect(() => {
    if (!hit || hit.chat !== c.conversationId || c.loading) return;
    const t = c.turns.find((t) => t.id === hit.turn);
    chooseHit(undefined);
    if (!t) return;
    const v = o.revisions.find((v) => v.id === t.guideRevisionId);
    const i = Math.max(
      0,
      guideSections(t.answer).findIndex((p) => p.text.toLocaleLowerCase().includes(hit.query.toLocaleLowerCase())),
    );
    if (v && v.summary === t.answer) {
      openVersion(v);
      show();
      requestAnimationFrame(() => {
        if (doc.current) jumpTo(doc.current, v.id + "-" + i, 0, hit.query);
      });
    } else locate({ anchor: hit.question ? "question-" + t.id : "guide-" + t.id + "-" + i, query: hit.query });
  }, [hit, c.loading, c.conversationId]);
  useLayoutEffect(
    () => setSidebar(sourcesVisible ? document.getElementById("guide-navigation") : null),
    [sourcesVisible, course?.id],
  );
  useEffect(() => {
    const find = () => openNav(view ? "目录" : "对话", true);
    const esc = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !e.isComposing &&
        pane &&
        !document.querySelector('.pointer-menu,[aria-modal="true"],.popover[open],.nav-scrim')
      ) {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("guide:search", find);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("guide:search", find);
      window.removeEventListener("keydown", esc, true);
    };
  });
  useEffect(() => {
    if (notice) {
      const t = setTimeout(() => message(""), 2500);
      return () => clearTimeout(t);
    }
  }, [notice]);
  const wasBuilding = useRef(o.building);
  useEffect(() => {
    if (o.building && pane === "generate") show("task");
    if (wasBuilding.current && !o.building && o.task?.state === "completed") {
      if (o.task.publication !== "draft" && o.selectedHistory === o.task.id) o.setHistory(false);
      message(o.task.review?.stage === "kept" ? "已保留当前稿" : "总览整理完成");
      if (pane === "task") show(o.task.publication === "draft" ? "versions" : undefined);
    }
    wasBuilding.current = o.building;
  }, [o.building, o.task?.state]);
  const alternates = useMemo(() => {
    if (!source) return [];
    const values = [
      ...(view?.frameworkSources || []),
      ...c.turns.flatMap((t) => [...t.snapshot.sources, ...(t.toolSources || [])]),
    ];
    return [...new Map([source, ...values].map((v) => [v.id, v])).values()];
  }, [source, view, c.turns]);
  if (!course)
    return (
      <main className="workspace-page guide-workspace guide-no-course">
        <div className="guide-shell">
          <h1>从一门课程开始</h1>
          <p>把相关课件放进同一门课程，整理知识脉络。</p>
          <button className="primary" onClick={onCreate}>
            新建课程
          </button>
        </div>
      </main>
    );
  const added = current ? o.selected.filter((id) => !current.documentIds.includes(id)).length : 0;
  const removed = current ? current.documentIds.filter((id) => !o.selected.includes(id)).length : 0;
  const generation = (
    <>
      <div className="guide-subtitle">
        {o.selected.length} 份资料 · {o.pages.toLocaleString()} 页
      </div>
      {current && (
        <p className="guide-notice">
          {(added > 0 || removed > 0) && `新增 ${added} 份，移出 ${removed} 份。`}
          新稿生成后，可与当前总览对照再采用。
        </p>
      )}
      {!o.selected.length && <button onClick={() => { show(); openNav("资料"); }}>选择课程资料</button>}
      {o.documents.some((d) => o.selected.includes(d.id) && d.indexStatus === "indexing") && (
        <p>正在建立资料索引，完成后即可生成。</p>
      )}
      <GuideInput r={r} o={o} chat={c} input={input} onSent={() => {}} />
    </>
  );
  const progress = o.task && (
    <>
      <GuideStatus task={o.task} live={o.progress} elapsed={duration(o.elapsed)} />
      {o.task.error && <p className="guide-error">{aiErrorMessage(o.task.error)}</p>}
      <div className="guide-task-actions">
        {canPreview && !preview && (
          <button className="primary" onClick={() => openVersion(o.task!)}>预览草稿</button>
        )}
        {canPreview && (
          <button disabled={o.busy} onClick={() => void keepDraft()}>
            {o.building ? "结束审稿并保留" : "保留此稿"}
          </button>
        )}
        {o.building ? (
          <button disabled={o.busy} onClick={o.stop}>{reviewing ? "暂停审稿" : "暂停生成"}</button>
        ) : o.task.state !== "completed" ? (
          <>
            {review?.stage !== "attention" && (
              <button disabled={o.busy} onClick={o.resume}>{reviewing ? "继续审稿" : "继续生成"}</button>
            )}
            {!current && (
              <button disabled={o.busy} onClick={() => { show(); o.setHistory(false); c.setGenerating(true); focus(); }}>
                修改要求并重新生成
              </button>
            )}
          </>
        ) : (
          <button onClick={() => openVersion(o.task!)}>查看结果</button>
        )}
        <button onClick={() => show("records")}>执行详情</button>
      </div>
    </>
  );
  const versions = o.revisions
    .filter((v) => v.kind === "guide")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const draft = versions.find((v) => v.publication === "draft" && v.state === "completed" && v.summary && v.baseRevisionId === current?.id);
  const active = o.progress?.active?.[0];
  return (
    <InspectSource.Provider value={inspect}>
      {sidebar &&
        createPortal(
          <>
            <div className="sidebar-sections guide-nav-tabs">
              {(["目录", "资料", "对话"] as Nav[]).map((k) => (
                <button
                  key={k}
                  disabled={k === "目录" && !ready}
                  aria-pressed={visibleNav === k}
                  onClick={() => {
                    tab(k);
                    search("");
                  }}
                >
                  {k}
                </button>
              ))}
            </div>
            {visibleNav === "资料" ? (
              <OverviewSources r={r} overview={o} onNavigate={onNavigate} />
            ) : (
              <>
                <div className="overview-source-search">
                  <Icon name="search" size={15} />
                  <input
                    ref={filter}
                    type="search"
                    aria-label="搜索总览与对话"
                    placeholder="搜索总览与对话…"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                </div>
                <div className="guide-nav-list">
                  {query.trim() ? (
                    <GuideSearch
                      course={key}
                      query={query.trim()}
                      view={view}
                      pick={(h) => goChat(h.chat, h)}
                      go={seek}
                    />
                  ) : visibleNav === "目录" ? (
                    sections.map((p, i) => (
                      <button
                        key={p.key}
                        aria-current={selected === view?.id + "-" + i ? "location" : undefined}
                        onClick={() => seek(i)}
                      >
                        {p.title.replace(/[*_]/g, "")}
                      </button>
                    ))
                  ) : (
                    <>
                      <button
                        onClick={() => {
                          c.newConversation();
                          show("chat");
                          onNavigate();
                          focus();
                        }}
                      >
                        <Icon name="plus" size={15} />
                        新对话
                      </button>
                      <button aria-pressed={pinsOnly} onClick={() => showPins(!pinsOnly)}>
                        <Icon name="pin" size={15} />
                        本对话收藏
                      </button>
                      {pinsOnly ? (
                        c.turns.some((t) => stars.includes(t.id)) ? (
                          c.turns
                            .filter((t) => stars.includes(t.id))
                            .map((t) => (
                              <button
                                key={t.id}
                                onClick={() => {
                                  show("chat");
                                  locate({ anchor: "question-" + t.id, query: "" });
                                  onNavigate();
                                }}
                              >
                                {t.question.slice(0, 70)}
                              </button>
                            ))
                        ) : (
                          <p>点击回答下方的「收藏」即可在这里回看。</p>
                        )
                      ) : (
                        c.conversations.map((conv) => (
                          <button
                            key={conv.id}
                            aria-current={c.conversationId === conv.id ? "page" : undefined}
                            onClick={() => goChat(conv.id)}
                          >
                            <small>
                              {dateLabel(conv.updatedAt || conv.createdAt)}
                              {conv.branchTurnId ? " · 分支" : ""}
                            </small>
                            {conv.title}
                          </button>
                        ))
                      )}
                    </>
                  )}
                </div>
              </>
            )}
          </>,
          sidebar,
        )}
      <main
        className="workspace-page guide-workspace guide-reader"
        data-focus={!!pane && expanded}
        data-pane={pane || "none"}
      >
        <div className="guide-head">
          {!sourcesVisible && (
            <button onClick={() => openNav(ready ? "目录" : "资料")}>
              <Icon name="list" size={16} />
              {ready ? "目录" : "资料"}
            </button>
          )}
          {ready && (
            <button className="guide-version" onClick={() => show("versions")} aria-label="总览版本">
              <Icon name="history" size={15} />
              {preview ? "草稿预览" : view?.publication === "draft" ? "总览草稿" : o.history ? "历史版本" : draft ? "有待查看的草稿" : "当前总览"}
              <Icon name="down" size={12} />
            </button>
          )}
          {o.history && (
            <button
              onClick={() => {
                o.setHistory(false);
                show();
              }}
            >
              {current ? "返回当前稿" : "返回进度"}
            </button>
          )}
          {o.building && (
            <button className="guide-running" onClick={() => show("task")} title={statusTitle || active?.title}>
              <span className="status-dot" />
              {statusTitle || `${active?.title || "整理中"} · ${o.progress?.completed ?? o.task?.analyzedDocumentIds?.length ?? 0}/${o.task?.documentIds.length}`} · {duration(o.elapsed)}
            </button>
          )}
          {!o.building && o.task && ["paused", "failed", "partial"].includes(o.task.state) && (
            <button onClick={() => show("task")}>查看进度</button>
          )}
          {ready && canPreview && !preview && (
            <button className="guide-preview-button" onClick={() => openVersion(o.task!)}>预览草稿</button>
          )}
          <span className="guide-spacer" />
          {ready && !reviewing && !preview && pane !== "generate" && pane !== "chat" && <GuideModelControls r={r} o={o} />}
          {ready && !preview && !o.building && (
            <button
              className="guide-customize"
              disabled={o.busy}
              aria-expanded={pane === "generate"}
              onClick={() => {
                if (pane === "generate") close();
                else { show("generate"); focus(); }
              }}
              title={o.stale ? "资料或学习目标有变化，填写生成要求并更新总览" : "填写生成要求并更新总览"}
            >
              <Icon name="edit" size={15} />
              更新总览{o.stale && <span aria-hidden="true" className="guide-has-change" />}
            </button>
          )}
          {ready && !preview && (
            <button
              className="guide-chat-toggle"
              aria-pressed={pane === "chat"}
              onClick={() => {
                if (pane === "chat") show();
                else {
                  show("chat");
                  focus();
                }
              }}
            >
              <Icon name="chat" size={16} />
              对话
            </button>
          )}
        </div>
        {o.error && (
          <p className="guide-error" role="alert">
            {aiErrorMessage(o.error)}
          </p>
        )}
        {notice && (
          <div className="guide-feedback" role="status">
            {notice}
          </div>
        )}
        <div className="guide-columns">
          <div className="guide-document guide-scroll" ref={doc} tabIndex={0} aria-label="总览正文">
            <div className="guide-paper">
              {view && ready ? (
                <>
                  <div className="guide-subtitle">
                    <strong>{course.name}</strong>
                    <span> / </span>
                    {view.guide?.preset.name} · {view.documentIds.length} 份资料 · {dateLabel(view.createdAt)}
                  </div>
                  {preview && (
                    <div className="guide-preview-note">
                      <span>{o.building ? "草稿会随审稿进度更新" : "已保存的草稿"}</span>
                      <button onClick={() => show("task")}>查看进度</button>
                      {view.id === o.task?.id && (
                        <button disabled={o.busy} onClick={() => void keepDraft()}>
                          {o.building ? "结束审稿并保留" : "保留此稿"}
                        </button>
                      )}
                    </div>
                  )}
                  <GuideText key={view.id} id={view.id} revision={view} reader={r} attach={attach} />
                  <div className="guide-end">
                    {!preview && <button onClick={askHere}>
                      <Icon name="chat" size={15} />
                      基于此稿提问
                    </button>}
                    <button onClick={() => doc.current?.scrollTo({ top: 0 })}>回到开头</button>
                  </div>
                </>
              ) : o.loading ? (
                <p role="status">正在读取总览…</p>
              ) : (
                <div className="guide-start">
                  <h1>{course.name}</h1>
                  {o.task && o.task.state !== "completed" && !c.generating ? progress : generation}
                </div>
              )}
            </div>
          </div>

          {pane && (
            <aside className="guide-rail" aria-label={labels[pane]}>
              <div className="guide-rail-head">
                <strong>{labels[pane]}</strong>
                <span className="guide-spacer" />
                {pane === "chat" && (
                  <>
                    <button onClick={() => openNav("对话")} title="对话历史" aria-label="对话历史">
                      <Icon name="history" size={16} />
                    </button>
                    <button
                      disabled={c.busy}
                      onClick={() => {
                        c.newConversation();
                        focus();
                      }}
                    >
                      <Icon name="plus" size={15} />
                      新对话
                    </button>
                  </>
                )}
                {pane === "generate" && <button onClick={() => { show("chat"); focus(); }}>返回问答</button>}
                <button
                  className="guide-expand"
                  aria-label={expanded ? "恢复分栏" : "展开面板"}
                  onClick={() => expand(!expanded)}
                >
                  <Icon name={expanded ? "collapse" : "expand"} size={16} />
                </button>
                <button aria-label="关闭侧栏" onClick={close}>
                  <Icon name="close" size={16} />
                </button>
              </div>
              {pane === "chat" ? (
                <>
                  {c.revision && (
                    <div className="guide-chat-base">
                      <button onClick={() => openVersion(c.revision!)}>
                        {c.revision.id === current?.id
                          ? "基于当前总览"
                          : c.revision.publication === "draft"
                            ? "基于草稿"
                            : "基于历史版本"}{" "}
                        · {dateLabel(c.revision.createdAt)}
                      </button>
                      {c.revision.id !== view?.id && <button onClick={askHere}>改用所读版本</button>}
                      {c.conversation?.parentConversationId && (
                        <button onClick={() => goChat(c.conversation!.parentConversationId!)}>回到原对话</button>
                      )}
                    </div>
                  )}
                  <Dialogue
                    r={r}
                    o={o}
                    chat={c}
                    input={input}
                    act={act}
                    stars={stars}
                    attach={attach}
                    locate={location}
                    visible
                  />
                </>
              ) : (
                <div className="guide-rail-body guide-scroll">
                  {pane === "generate" && generation}
                  {pane === "task" && progress}
                  {pane === "source" && source && (
                    <SourcePanel
                      key={source.id}
                      source={source}
                      r={r}
                      attach={(text) => attach(text, back.current === "chat" ? c.revision?.id : view?.id)}
                      pick={pick}
                      other={alternates}
                    />
                  )}
                  {pane === "records" && (
                    <>
                      <ExecutionRecord r={r} overview={o} />
                      <GuidePromptPreview preset={o.recordRevision?.guide?.preset || o.preset} />
                    </>
                  )}
                  {pane === "versions" && (
                    <div className="guide-versions">
                      {view?.review && view.state === "completed" && <div className="guide-version-review">
                        <strong>{reviewLabel(view.review)}</strong>
                        <ReviewLog review={view.review} />
                      </div>}
                      {versions.map((v) => (
                        <button key={v.id} onClick={() => (v.summary ? openVersion(v) : show("task"))}>
                          <strong>
                            {v.state !== "completed" ? v.summary ? "草稿预览" : "生成进度" : v.id === current?.id ? "当前总览" : v.publication === "draft" ? "草稿" : "历史版本"} ·{" "}
                            {v.guide?.preset.name}
                          </strong>
                          <small>
                            {dateLabel(v.createdAt)} · {v.documentIds.length} 份资料
                          </small>
                          <span>{v.guide?.learnerRequest?.slice(-90)}</span>
                        </button>
                      ))}
                      <button onClick={() => show("records")}>执行详情</button>
                    </div>
                  )}
                  {pane === "compare" && view && current && (
                    <>
                      <div className="guide-compare-tools">
                        <button onClick={askHere}>基于此稿提问</button>
                        <button
                          disabled={
                            o.busy ||
                            view.state !== "completed" ||
                            !!view.qualityIssues?.length ||
                            (view.publication === "draft" && view.baseRevisionId !== current.id)
                          }
                          className="primary"
                          onClick={() => void adopt(view)}
                        >
                          {view.publication === "draft" ? "采用完整草稿" : "恢复此版本"}
                        </button>
                      </div>
                      {view.publication === "draft" && view.baseRevisionId !== current.id && (
                        <p>此稿基于较早版本。可以在当前稿中继续修订。</p>
                      )}
                      {view.qualityIssues?.map((issue) => (
                        <p key={issue} className="guide-error">
                          {issue}
                        </p>
                      ))}
                      {view.review && <ReviewLog review={view.review} />}
                      <GuideChanges
                        key={view.id}
                        base={current}
                        other={view}
                        busy={o.busy}
                        r={r}
                        adopt={(name) => void adopt(view, name)}
                      />
                    </>
                  )}
                </div>
              )}
            </aside>
          )}
        </div>
      </main>
    </InspectSource.Provider>
  );
}

function ExecutionRecord({ r, overview: o }: { r: Reader; overview: Overview }) {
  const revision = o.recordRevision;
  const sources = new Map(o.record?.turns.flatMap((t) => t.sources).map((s) => [s.id, s]) || []);
  return (
    <section className="guide-records" aria-label="执行记录">
      <div className="guide-records-heading">
        <div>
          <h2>执行记录</h2>
          <p>
            {revision?.kind === "guide"
              ? `${revision.analyzedDocumentIds?.length || 0} 份课件已分析 · ${revision.calls || 0} 次处理记录 · ${duration(revision.elapsedMs || 0)}`
              : "旧版逐页整理记录"}
          </p>
        </div>
        <button aria-label="关闭执行记录" onClick={() => o.setDetails(false)}>
          <Icon name="close" size={16} />
        </button>
      </div>
      {revision?.guideUsage && <GuideTokens usage={revision.guideUsage} />}
      {o.sessionOptions.length > 1 && (
        <select aria-label="历史阅读会话" value={o.activeRecordId} onChange={(e) => o.setRecordId(e.target.value)}>
          {o.sessionOptions.map((s) => (
            <option value={s.id} key={s.id}>
              {s.title}
            </option>
          ))}
        </select>
      )}
      {o.recordLoading && <p role="status">正在读取执行记录…</p>}
      {o.recordError && (
        <p className="turn-error" role="alert">
          {o.recordError}
        </p>
      )}
      {o.record?.turns.map((turn, i) => (
        <details key={turn.id}>
          <summary>
            {turn.key.startsWith("guide") ? "导读综合" : `资料分析 ${i + 1}`}
            <span>{turn.state === "completed" ? "完成" : "未完成"}</span>
          </summary>
          <p>
            {turn.sources.length} 处资料来源 · {turn.imageCount ?? turn.images.length} 幅图像
            {turn.evidence?.length ? ` · ${turn.evidence.length} 条补充查阅记录` : ""}
          </p>
          <RichAnswer
            text={turn.answer || (turn.error ? aiErrorMessage(turn.error) : "")}
            sources={sources}
            navigate={r.navigateSource}
          />
        </details>
      ))}
      {!o.sessionOptions.length &&
        revision?.pages.map((p) => (
          <details key={p.documentId + p.page}>
            <summary>
              {r.documents.find((d) => d.id === p.documentId)?.name || "历史课件"} · 第 {p.page} 页
            </summary>
            <RichAnswer
              text={p.summary || p.error || ""}
              sources={new Map(p.sources.map((s) => [s.id, s]))}
              navigate={r.navigateSource}
            />
          </details>
        ))}
    </section>
  );
}
