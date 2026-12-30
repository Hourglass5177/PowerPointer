import { useEffect, useState } from "react";
import {
  pageRanges,
  type Proposal,
  type StudyView,
  type StudyVersion,
  type StudyPart,
  type StudyScope,
  type StudyExams,
} from "../shared/study-notes.ts";
import { api } from "./api.ts";
import { Icon } from "./controls.tsx";
import { DiffText, StudyBody, savedDraft, type Jump } from "./StudyArticle.tsx";
import { useScrollOffset } from "./useReadingPosition.ts";
import type { Reader } from "./useReader.ts";
import "./study-revisions.css";

type Choice = "merge" | "replace";
type Pick = { id: string; version: string; choice: Choice };
type Common = { view: StudyView; busy: boolean; navigate: Jump; close: () => void };
type CompareMode = "新稿" | "原文" | "看变化";

export function StudyReview({
  view,
  busy,
  navigate,
  close,
  accept,
  archive,
}: Common & {
  accept: (choices: Pick[]) => void;
  archive: () => void;
}) {
  const proposals = view.proposals;
  const cursorKey = "study-review-section:" + view.progress?.id;
  const [cursor, setCursor] = useState(() => sessionStorage.getItem(cursorKey) || "");
  const [mode, setMode] = useState<CompareMode>("新稿");
  const [picked, choose] = useState<Record<string, Pick>>({});
  const parts = new Map(view.parts.map((p) => [p.id, p]));
  const index = Math.max(
    0,
    proposals.findIndex((p) => p.id === cursor),
  );
  const q = proposals[index];
  const root = useScrollOffset<HTMLDivElement>("review:" + view.progress?.id + ":" + q?.id + ":" + mode);
  const decision = (p: Proposal): Pick | undefined => {
    if (savedDraft(parts.get(p.id)!)) return;
    if (picked[p.id]?.version === p.version) return picked[p.id];
    if (!p.conflict && !p.outdated) return { id: p.id, version: p.version, choice: "merge" };
  };
  const ready = proposals.flatMap((p) => decision(p) || []);
  const jump = (id: string) => {
    sessionStorage.setItem(cursorKey, id);
    setCursor(id);
    setMode("新稿");
  };
  if (!q)
    return (
      <div className="study-row">
        <button onClick={close}>返回正文</button>
      </div>
    );
  const part = parts.get(q.id)!;
  const draft = !!savedDraft(part),
    pick = decision(q);
  const selected = pick?.choice === "merge" ? q.merged : q.suggested;
  const next = proposals[index + 1] || proposals[index - 1];
  const label = (p: Proposal) =>
    savedDraft(parts.get(p.id)!) ? "有草稿" : p.outdated ? "已换版" : p.conflict ? "需确认" : "";
  const unchanged = selected.text === part.text && selected.title === part.title;
  const accepted = view.progress?.accepted || 0;
  return (
    <div className="study-review" aria-label="采纳新稿">
      <div className="study-bar">
        <div className="study-row">
          <button className="back" onClick={close} title="保留全部待采纳小节">
            <Icon name="left" size={15} />
            稍后处理
          </button>
          <span className="flex-space" />
          <button disabled={busy} title="移到笔记历史，之后可以接着采纳" onClick={archive}>
            <Icon name="archive" size={15} />
            存入历史
          </button>
        </div>
        <div className="revision-count" role="status">
          <strong>{proposals.length} 节待采纳</strong>
          <span>{accepted > 0 ? "已采纳 " + accepted + " 节" : "未采纳的小节会保留"}</span>
        </div>
        <div className="section-picker">
          <select aria-label="选择待采纳小节" value={q.id} onChange={(e) => jump(e.target.value)}>
            {proposals.map((p) => (
              <option key={p.id} value={p.id}>
                {parts.get(p.id)?.title}
                {label(p) ? " · " + label(p) : ""}
              </option>
            ))}
          </select>
          {proposals.length > 1 && (
            <>
              <button disabled={!index} aria-label="上一节" onClick={() => jump(proposals[index - 1].id)}>
                <Icon name="left" size={16} />
              </button>
              <button
                disabled={index === proposals.length - 1}
                aria-label="下一节"
                onClick={() => jump(proposals[index + 1].id)}
              >
                <Icon name="right" size={16} />
              </button>
            </>
          )}
        </div>
        <div className="study-row">
          <div className="revision-tabs" role="group" aria-label="对照内容">
            {(["新稿", "原文", "看变化"] as const).map((m) => (
              <button key={m} onClick={() => setMode(m)} aria-pressed={m === mode}>
                {m}
              </button>
            ))}
          </div>
          <span className="flex-space" />
          <small>第 {pageRanges(part.pages)} 页</small>
        </div>
      </div>
      <div className="study-scroll" ref={root}>
        <div className="revision-body">
          {mode === "看变化" ? (
            <DiffText before={part.text} after={selected.text} />
          ) : (
            <StudyBody content={mode === "原文" ? part : selected} clips={part.clips} navigate={navigate} />
          )}
        </div>
      </div>
      <div className="revision-actions">
        {draft ? (
          <p>本节还有本机草稿，请先回正文保存或取消编辑。</p>
        ) : (
          (part.edited || q.conflict || q.outdated) && (
            <>
              <p>
                {q.outdated
                  ? "正文已换版，请对照后决定是否采用新稿。"
                  : q.conflict
                    ? "新稿和手改有重叠，请选择保留方式。"
                    : "本节有手改，默认保留你的修改。"}
                {part.clips.length > 0 ? " 插入的摘录会保留。" : ""}
              </p>
              <select
                aria-label="本节处理方式"
                value={pick?.choice || ""}
                onChange={(e) =>
                  choose({
                    ...picked,
                    [q.id]: { id: q.id, version: q.version, choice: e.target.value as Choice },
                  })
                }
              >
                {!pick && (
                  <option value="" disabled>
                    选择本节处理方式
                  </option>
                )}
                {!q.outdated && <option value="merge">合并，保留手改</option>}
                <option value="replace">采用新稿，替换正文</option>
              </select>
            </>
          )
        )}
        {unchanged && pick && <p>所选内容与正文相同。</p>}
        {ready.length !== proposals.length && proposals.length > 1 && (
          <p>{proposals.length - ready.length} 节需单独处理，将继续保留。</p>
        )}
        <div className="revision-buttons">
          <button
            className={proposals.length === 1 ? "primary" : "secondary"}
            disabled={!pick || busy}
            onClick={() => {
              if (!pick) return;
              if (next) jump(next.id);
              accept([pick]);
            }}
          >
            <Icon name="check" size={16} />
            采纳本节
          </button>
          {proposals.length > 1 && (
            <button className="primary" disabled={busy || !ready.length} onClick={() => accept(ready)}>
              {ready.length === proposals.length ? "全部采纳" : "采纳可用的 " + ready.length + " 节"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const stamp = (time: number) =>
  new Date(time).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
export function StudyTimeline({
  view,
  scope,
  busy,
  navigate,
  close,
  restore,
  reopen,
}: Common & {
  scope: StudyScope;
  restore: (version: string) => void;
  reopen: (id: string) => void;
}) {
  const [versions, set] = useState<StudyVersion[]>();
  const [selected, select] = useState<StudyVersion>();
  const [preview, show] = useState<StudyPart[]>();
  const [error, fail] = useState("");
  const [confirm, ask] = useState(false);
  const [retry, reload] = useState(0);
  const [partId, pick] = useState("");
  const [diff, toggle] = useState(false);
  const query = new URLSearchParams({
    documentId: scope.documentId,
    ...(scope.courseId ? { courseId: scope.courseId } : {}),
  });
  const path = "/study/versions" + (selected ? "/" + selected.id : "") + "?" + query;
  useEffect(() => {
    const c = new AbortController();
    fail("");
    void (async () => {
      if (selected) {
        const parts = await api<StudyPart[]>(path, { signal: c.signal });
        if (!c.signal.aborted) show(parts);
      } else {
        const list = await api<StudyVersion[]>(path, { signal: c.signal });
        if (!c.signal.aborted) set(list);
      }
    })().catch((e) => {
      if (!c.signal.aborted) fail(e.message);
    });
    return () => c.abort();
  }, [path, retry]);
  const current = view.parts.find((p) => p.id === partId);
  const old = preview?.find((p) => p.id === partId) || preview?.[0];
  const blocked = view.progress
    ? "请先处理进行中的更新或将新稿存入历史。"
    : view.parts.some((p) => savedDraft(p))
      ? "请先保存或取消本机草稿。"
      : "";
  const names = (v: StudyVersion) =>
    v.changed.map((id) => view.parts.find((p) => p.id === id)?.title).filter(Boolean);
  const disabled = busy || !!view.progress;
  return (
    <div className="study-review study-timeline" aria-label="笔记历史">
      <div className="study-bar">
        <div className="study-row">
          <button
            className="back"
            onClick={() => {
              if (!selected) return close();
              select(undefined);
              show(undefined);
              ask(false);
              toggle(false);
            }}
          >
            <Icon name="left" size={16} />
            {selected ? "全部版本" : "返回正文"}
          </button>
          <span className="flex-space" />
          <strong>{selected ? selected.label : "笔记历史"}</strong>
        </div>
        {selected && (
          <small>
            {stamp(selected.savedAt)} · {Object.keys(selected.sections).length} 节
          </small>
        )}
        {selected && old && (
          <div className="section-picker">
            <select
              aria-label="预览历史小节"
              value={old.id}
              onChange={(e) => {
                pick(e.target.value);
                ask(false);
              }}
            >
              {preview!.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
            {current && (
              <button aria-pressed={diff} onClick={() => toggle(!diff)}>
                {diff ? "看原稿" : "对比当前"}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="study-scroll" key={selected?.id + partId}>
        {error && (
          <p className="study-warning" role="alert">
            {error}
            <button onClick={() => reload(retry + 1)}>重试</button>
          </p>
        )}
        {!selected && (
          <div className="version-list">
            {view.archives?.map((v) => (
              <div className="version-item archived" key={v.id}>
                <strong>待采纳稿 · {v.count} 节</strong>
                <small>{stamp(v.savedAt)}</small>
                {v.request && <span>{v.request}</span>}
                <button
                  disabled={disabled}
                  title={disabled ? "先处理当前更新" : undefined}
                  onClick={() => reopen(v.id)}
                >
                  继续采纳
                  <Icon name="right" size={15} />
                </button>
              </div>
            ))}
            {!versions && !error && <p>正在读取历史…</p>}
            {versions?.length === 0 && <p>主笔记已保存。下次修改后可以在这里对照两个版本。</p>}
            {versions?.map((v, i) => (
              <button
                key={v.id}
                className="version-item"
                onClick={() => {
                  pick(v.changed.find((id) => v.sections[id]) || Object.keys(v.sections)[0]);
                  select(v);
                }}
              >
                <strong>
                  {v.label}
                  {i === 0 && <em>当前</em>}
                </strong>
                <small>
                  {stamp(v.savedAt)} · 第 {versions.length - i} 版
                </small>
                <span>
                  {v.changed.length === 1 && names(v).length ? names(v)[0] : "涉及 " + v.changed.length + " 节"}
                </span>
                <Icon name="right" size={16} />
              </button>
            ))}
          </div>
        )}
        {selected && !preview && !error && <p className="revision-body">正在读取正文…</p>}
        {selected && old && (
          <div className="revision-body">
            {!!selected.request && (
              <details className="revision-request">
                <summary>当时的整理要求</summary>
                <p>{selected.request}</p>
              </details>
            )}
            {diff && current ? (
              <DiffText before={current.text} after={old.text} afterLabel="历史版本" />
            ) : (
              <StudyBody content={old} clips={old.clips} navigate={navigate} />
            )}
          </div>
        )}
      </div>
      {selected && old && selected.id !== view.snapshot && (
        <div className="revision-actions">
          <p>
            {blocked ||
              (confirm ? "将整篇正文恢复到这个版本，当前稿仍可从历史找回。" : "恢复整篇会生成一个新版本。")}
          </p>
          <div className="revision-buttons">
            {confirm && <button onClick={() => ask(false)}>取消</button>}
            <button
              className="primary"
              disabled={!!blocked || busy}
              onClick={() => (confirm ? restore(selected.id) : ask(true))}
            >
              {confirm ? "确认恢复整篇" : "恢复整篇"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ExamLinks({
  exams,
  id,
  r,
  navigate,
}: {
  exams: StudyExams;
  id: string;
  r: Reader;
  navigate: Jump;
}) {
  const hits = exams.sections[id];
  const [opened, open] = useState(false);
  if (!hits?.length) return null;
  return (
    <details data-no-pick="" className="study-exam" onToggle={(e) => open(e.currentTarget.open)}>
      <summary>
        相关试题 <span>{hits.length} 个标签 · 来自课程总览</span>
      </summary>
      {opened && (
        <>
          <p>数字表示含该标签的试卷份数，涵盖各章。点题号查看原题。</p>
          {hits.map((hit) => (
            <details key={hit.topic}>
              <summary>
                {hit.topic}
                <span>
                  {hit.papers} / {exams.papers} 份
                </span>
              </summary>
              {hit.sources.map((s) => {
                const doc = r.documents.find((d) => d.id === s.documentId);
                return (
                  <button
                    key={s.documentId + s.question}
                    title={s.task}
                    disabled={!doc}
                    onClick={() => navigate(s.page, s.documentId)}
                  >
                    <Icon name="file" size={14} />
                    <span>
                      {r.course?.displayNames?.[s.documentId] || doc?.name || "试卷已移除"} · 第 {s.page} 页 ·{" "}
                      {s.question}
                    </span>
                  </button>
                );
              })}
            </details>
          ))}
        </>
      )}
    </details>
  );
}
