import { BufferedTextarea } from "./BufferedInput.tsx";
import { effortLabel } from "../shared/ai.ts";
import { TurnStatus } from "./chat/TurnStatus.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Reader } from "./useReader.ts";
import type { Overview } from "./useOverview.ts";
import type { KnowledgeRevision, Source } from "../shared/types.ts";
import { RichAnswer } from "./RichAnswer.tsx";
import { Icon } from "./controls.tsx";
import { ModelSelect } from "./AIControls.tsx";
import { defaultEffort, modelEfforts } from "../shared/ai.ts";
import { GuidePromptPreview } from "./GuidePresetEditor.tsx";
import { useGuideChat } from "./useGuideChat.ts";
import { aiErrorMessage } from "../shared/ai-errors.ts";
import "./overview.css";

const phaseLabels: Record<string, string> = { preparing: "准备资料", planning: "安排阅读", analyzing: "阅读资料与整理考题", synthesizing: "撰写课程总览", reviewing: "检查讲解与考题出处" };
const duration = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const dateLabel = (date: string) => new Date(date).toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
function sourceMap(revision?: KnowledgeRevision) { return new Map<string, Source>([...(revision?.frameworkSources || []), ...(revision?.pages.flatMap(p => p.sources) || []), ...(revision?.chapters.flatMap(c => c.sources || []) || [])].map(s => [s.id, s])); }
function GuideBody({ text, sources, r, id }: { text: string; sources: Map<string, Source>; r: Reader; id: string }) {
  const parts = text.split(/(?=^##\s)/m).filter(s => s.trim()).map((text, i) => ({ text, id: `${id}-section-${i}`, title: /^##\s+(.+)$/m.exec(text)?.[1] || "导读" }));
  return <div className="guide-article answer answer-v2">
    {parts.length > 2 && <details className="guide-answer-toc"><summary>本条总览目录</summary><nav>{parts.map(p => <a key={p.id} href={`#${p.id}`} onClick={e => { e.preventDefault(); document.getElementById(p.id)?.scrollIntoView({ block: "start", behavior: "smooth" }); }}>{p.title}</a>)}</nav></details>}
    {parts.map(p => /考题逐题索引/.test(p.title) ? <details id={p.id} key={p.id} className="guide-question-index"><summary>考题逐题索引 · 查看原题、分值和出处</summary><RichAnswer text={p.text} sources={sources} navigate={r.navigateSource} /></details> : <section id={p.id} key={p.id}><RichAnswer text={p.text} sources={sources} navigate={r.navigateSource} /></section>)}
  </div>;
}
export function OverviewWorkspace({ r, overview: o, onCreate, sourcesVisible, onOpenSources }: { r: Reader; overview: Overview; onCreate: () => void; sourcesVisible: boolean; onOpenSources: () => void }) {
  const chat = useGuideChat(r, o), root = useRef<HTMLElement>(null), content = useRef<HTMLDivElement>(null), composer = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(false), [historyOpen, setHistoryOpen] = useState(false);
  useLayoutEffect(() => { setHistoryOpen(false); follow.current = false; }, [chat.conversationId, o.history]);
  useLayoutEffect(() => {
    // The composer and bottom padding are part of this scroll area too.
    if (follow.current && root.current) root.current.scrollTop = root.current.scrollHeight;
  }, [chat.turns, o.revisions]);
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (follow.current && root.current) root.current.scrollTop = root.current.scrollHeight;
    });
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [o.course?.id]);
  if (!o.course) return <main className="workspace-page guide-workspace"><div className="guide-shell guide-no-course"><span className="guide-eyebrow">课程总览</span><h1>从一门课程开始</h1><p>把相关资料放在一起，从认识课程开始，一步步学会。</p><button className="primary" onClick={onCreate}>新建课程</button></div></main>;
  const running = !!chat.active || o.building, disabled = chat.busy || o.busy || chat.loading || running;
  const needsConnection = !o.model || (o.settings.connectionId === "codex" && !r.auth.authenticated);
  const canSend = !disabled && !!o.selected.length && !needsConnection && (chat.generateMode ? o.readyToGenerate : !!chat.draft.trim());
  const submit = () => { follow.current = true; void chat.send(); };
  const regenerate = () => { chat.prepareGeneration(); requestAnimationFrame(() => composer.current?.focus()); };
  return <main ref={root} className="workspace-page guide-workspace guide-conversation-workspace" onWheel={e => { if (e.deltaY < 0) follow.current = false; }} onScroll={() => { const el = root.current; if (el) follow.current = !o.history && el.scrollHeight - el.scrollTop - el.clientHeight < 8; }}>
    <div ref={content} className="guide-shell">
      <header className="guide-heading"><div><span className="guide-eyebrow">课程总览</span><h1>{o.course.name}</h1><p className="guide-meta"><span>{o.selected.length} 份资料</span><span>{o.pages.toLocaleString()} 页</span><span>{o.preset.name}</span></p></div><div className="guide-heading-actions">
        <button aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}><Icon name="history" size={17} />对话历史</button>
        <button disabled={disabled || !o.selected.length} onClick={() => void chat.newConversation()}><Icon name="plus" size={17} />新对话</button>
        {!sourcesVisible && <button onClick={onOpenSources}><Icon name="slides" size={17} />资料来源</button>}
      </div></header>
      {historyOpen && <nav className="guide-conversation-history" aria-label="总览对话历史">{chat.conversations.map(c => <button key={c.id} aria-current={c.id === chat.conversationId ? "true" : undefined} onClick={() => chat.select(c.id)}><strong>{c.title}</strong><span>{dateLabel(c.updatedAt || c.createdAt)}</span></button>)}</nav>}
      <div className="guide-toolbar"><fieldset disabled={disabled}><legend className="sr-only">模型与学习目标</legend>
        <label className="guide-preset-select">学习目标<select aria-label="学习预设" value={o.preset.id} onChange={e => o.choosePreset(e.target.value)}>{o.presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <div className="guide-model-control"><ModelSelect models={r.models} value={o.settings} ai={r.ai} onChange={value => o.setSettings(s => ({ ...s, ...value }))} /></div>
        <label className="guide-web"><input type="checkbox" checked={!!o.settings.webSearch} onChange={e => o.setSettings(s => ({ ...s, webSearch: e.target.checked }))} />联网补充</label>
      </fieldset><details className="popover"><summary aria-label="总览设置"><Icon name="tools" size={18} /></summary><div className="popover-panel guide-settings"><label>思考强度<select disabled={disabled} value={o.settings.reasoningEffort || defaultEffort(o.model)} onChange={e => o.setSettings(s => ({ ...s, reasoningEffort: e.target.value }))}><option value="">模型默认</option>{modelEfforts(o.model).map(e => <option key={e} value={e}>{effortLabel(e)}</option>)}</select></label><button onClick={() => window.dispatchEvent(new CustomEvent("pointer:connect", { detail: "guide-presets" }))}>管理学习预设</button></div></details></div>
      {needsConnection && <div className="guide-connection" role="status"><p>请选择可用的 AI 模型后继续。</p><button onClick={() => window.dispatchEvent(new CustomEvent("pointer:connect"))}>连接设置</button></div>}
      <div className="guide-result-tools"><div><span className="guide-result-label">{chat.conversation?.title || "新的学习对话"}</span>{o.building && <span className="guide-live-status" role="status"><span className="guide-progress-dot is-running" />{phaseLabels[o.task?.phase || "preparing"] || "生成课程总览"} · {duration(o.elapsed)}</span>}{o.stale && <span className="guide-stale">资料或学习目标有变化</span>}</div><div>
        {o.current && <button onClick={() => { o.setSelectedHistory(o.current!.id); o.setHistory(true); }}>当前采用稿</button>}
        {!!o.revisions.length && <button aria-pressed={o.history} onClick={() => o.setHistory(!o.history)}>{o.history ? "返回对话" : "总览版本"}</button>}
        <button disabled={disabled || !o.selected.length} onClick={regenerate}>重新生成</button>
        {!!o.recordRevision && <button aria-expanded={o.details} onClick={() => o.setDetails(!o.details)}>执行详情</button>}
      </div></div>
      {o.details && <><ExecutionRecord r={r} overview={o} /><GuidePromptPreview preset={o.preset} />{o.recordRevision?.coverage && <p className="guide-notice">实际读取 {o.recordRevision.coverage.reduce((n, c) => n + c.textPages.length, 0)} 页正文、{o.recordRevision.coverage.reduce((n, c) => n + c.imagePages.length, 0)} 页图像；结构索引不等于正文阅读。</p>}</>}
      {o.history && (chat.error || o.error) && <p className="guide-error" role="alert">{aiErrorMessage(chat.error || o.error)}</p>}
      {chat.connectionLost && <p className="guide-notice" role="status">连接已断开，正在重连。已发送的问题会保留。</p>}
      {o.history ? <section className="guide-version-preview"><div className="guide-history-bar"><label>总览版本<select aria-label="历史版本" value={o.viewed?.id || ""} onChange={e => o.setSelectedHistory(e.target.value)}>{[...o.revisions].reverse().map(k => <option key={k.id} value={k.id}>{dateLabel(k.createdAt)} · {k.id === o.course?.knowledgeRevisionId ? "当前采用" : k.publication === "draft" ? "待采用" : "历史版本"}</option>)}</select></label><button onClick={() => o.setHistory(false)}>返回对话</button></div>{o.viewed && <><GuideBody id={`version-${o.viewed.id}`} r={r} text={o.viewed.summary || "此版本还没有完整正文。"} sources={sourceMap(o.viewed)} />{o.viewed.publication === "draft" && <button className="primary" disabled={o.busy || o.viewed.state !== "completed"} onClick={() => void o.adopt(o.viewed!)}>采用为当前总览</button>}</>}</section> : <div className="guide-dialogue" aria-label="总览对话记录">
        {chat.loading ? <p role="status">正在读取对话…</p> : !chat.turns.length && <section className="guide-chat-empty"><Icon name="map" size={28} /><h2>从认识这门课开始</h2><p>告诉我你的基础和目标。我会结合资料解释课程、整理重点，并给出学习顺序。</p><div className="guide-starter-actions">{["我是零基础，希望先看懂这门课，再按考点和题型速通。", "我想系统学懂这门课，请说明概念之间的关系和先修知识。"].map(text => <button key={text} onClick={() => { chat.setDraft(text); composer.current?.focus(); }}>{text}</button>)}</div></section>}
        {chat.turns.map(t => {
          const revision = o.revisions.find(k => k.id === t.guideRevisionId), full = revision?.summary || t.answer;
          const sources = new Map([...sourceMap(revision), ...t.snapshot.sources.map(s => [s.id, s] as const), ...(t.toolSources || []).map(s => [s.id, s] as const)]);
          return <article className="guide-chat-turn" id={`guide-message-${t.id}`} key={t.id}>
            <div className="guide-user-message"><div>{t.question}</div></div>
            <div className="guide-assistant-message"><div className="guide-message-label">Power Pointer{revision && <span>{revision.id === o.course?.knowledgeRevisionId ? "当前采用稿" : revision.publication === "draft" ? "总览草稿" : "课程总览"}</span>}</div>
              {revision && t.answer && revision.requestTurnId !== t.id && t.answer !== full && <RichAnswer text={t.answer} sources={sources} navigate={r.navigateSource} />}
              {full ? <GuideBody id={`guide-${t.id}`} r={r} text={full} sources={sources} /> : <p className="guide-notice" role="status">{t.state === "generating" || t.state === "preparing" ? "正在准备回答…" : "还没有完整回答。"}</p>}
              {(!revision || ["preparing", "generating"].includes(t.state)) && <TurnStatus turn={t} />}
              {t.error && <p className="guide-error" role="alert">{aiErrorMessage(t.error)}</p>}
              {revision?.qualityIssues?.map(issue => <p className="guide-error" key={issue}>{issue}</p>)}
              <div className="guide-message-actions">{revision?.publication === "draft" && <button className="primary" disabled={o.busy || revision.state !== "completed" || !!revision.qualityIssues?.length} onClick={() => void o.adopt(revision)}>采用为当前总览</button>}{["failed", "stopped", "unknown"].includes(t.state) && <button disabled={disabled} onClick={() => void chat.retry(t)}>继续 / 重试</button>}</div>
            </div>
          </article>;
        })}
        {o.building && <section className="guide-progress" role="status"><div className="guide-progress-top"><strong>{phaseLabels[o.task?.phase || "preparing"] || "生成课程总览"}</strong><time>{duration(o.elapsed)}</time></div><p>已分析 {o.task?.analyzedDocumentIds?.length || 0} / {o.task?.documentIds.length || o.selected.length} 份资料。</p>{o.task?.retries?.map(retry => <p key={`${retry.sessionId}:${retry.key}`}>{retry.title}：{retry.message}（第 {retry.attempt} 次{retry.maxRetries === null ? "，不限次数" : ` / ${retry.maxRetries}`}）</p>)}</section>}
      </div>}
      {!o.history && <form className="guide-composer" onSubmit={e => { e.preventDefault(); submit(); }}>
        {(chat.error || o.error) && <p className="guide-error" role="alert">{aiErrorMessage(chat.error || o.error)}</p>}
        <div className="guide-composer-heading"><span>{chat.generateMode ? "补充本次学习要求" : "继续讨论这门课"}</span>{chat.generateMode && !(!chat.conversation?.guideRevisionId && !chat.turns.length) && <button type="button" onClick={() => chat.setGenerating(false)}>返回问答</button>}</div>
        <BufferedTextarea key={`${r.courseId}:${chat.conversationId}`} ref={composer} aria-label={chat.generateMode ? "总览补充要求" : "总览对话输入"} rows={3} placeholder={chat.generateMode ? "可选：我的基础、考试目标、可用时间、特别想解决的问题…" : "继续追问，或告诉我你想怎样修改总览…"} value={chat.draft} onChange={e => chat.setDraft(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (canSend) submit(); } }} />
        <div className="guide-composer-footer"><span>{chat.generateMode ? "留空则按所选学习目标生成" : "Enter 发送 · Shift+Enter 换行"}</span>{running ? <button type="button" onClick={() => void chat.stop()} disabled={chat.busy}><Icon name="stop" size={16} />停止</button> : <button className="primary" type="submit" disabled={!canSend}>{chat.generateMode ? "生成总览" : "发送"}<Icon name="right" size={16} /></button>}</div>
      </form>}
    </div>
  </main>;
}

function ExecutionRecord({ r, overview: o }: { r: Reader; overview: Overview }) {
  const revision = o.recordRevision;
  const sources = new Map(o.record?.turns.flatMap(t => t.sources).map(s => [s.id, s]) || []);
  return <section className="guide-records" aria-label="执行记录">
    <div className="guide-records-heading"><div><h2>执行记录</h2><p>{revision?.kind === "guide" ? `${revision.analyzedDocumentIds?.length || 0} 份课件已分析 · ${revision.calls || 0} 次分析请求 · ${duration(revision.elapsedMs || 0)}` : "旧版逐页整理记录"}</p></div><button aria-label="关闭执行记录" onClick={() => o.setDetails(false)}><Icon name="close" size={16} /></button></div>
    {o.sessionOptions.length > 1 && <select aria-label="历史阅读会话" value={o.activeRecordId} onChange={e => o.setRecordId(e.target.value)}>{o.sessionOptions.map(s => <option value={s.id} key={s.id}>{s.title}</option>)}</select>}
    {o.recordLoading && <p role="status">正在读取执行记录…</p>}{o.recordError && <p className="turn-error" role="alert">{o.recordError}</p>}
    {o.record?.turns.map((turn, i) => <details key={turn.id}><summary>{turn.key.startsWith("guide") ? "导读综合" : `资料分析 ${i + 1}`}<span>{turn.state === "completed" ? "完成" : "未完成"}</span></summary><p>{turn.sources.length} 处资料来源 · {turn.images.length} 幅图像{turn.evidence?.length ? ` · ${turn.evidence.length} 条补充查阅记录` : ""}</p><RichAnswer text={turn.answer || (turn.error ? aiErrorMessage(turn.error) : "")} sources={sources} navigate={r.navigateSource} /></details>)}
    {!o.sessionOptions.length && revision?.pages.map(p => <details key={p.documentId + p.page}><summary>{r.documents.find(d => d.id === p.documentId)?.name || "历史课件"} · 第 {p.page} 页</summary><RichAnswer text={p.summary || p.error || ""} sources={new Map(p.sources.map(s => [s.id, s]))} navigate={r.navigateSource} /></details>)}
  </section>;
}
