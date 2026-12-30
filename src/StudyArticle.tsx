import { Fragment, memo, useEffect, useRef, useState, type ReactNode } from "react";
import type { LearningNote, Rect, Source, SelectionRef } from "../shared/types.ts";
import { normalizedRect } from "../shared/geometry.ts";
import { SelectableArticle } from "./SelectableArticle.tsx";
import { requestPointer } from "./selection.ts";
import type { Reader } from "./useReader.ts";
import {
  clipPattern,
  clipToken,
  pageRanges,
  type StudyClip,
  type StudyContent,
  type StudyPart,
  type StudyScope,
} from "../shared/study-notes.ts";
import { api, renderUrl } from "./api.ts";
import { RichAnswer } from "./RichAnswer.tsx";
import { Citation } from "./chat/Citation.tsx";
import { Icon } from "./controls.tsx";
import { plainPreview } from "../shared/markdown.ts";

export type Jump = (page: number, documentId?: string, rect?: Rect, rects?: Rect[]) => void;
export type NoteDraft = { title: string; text: string; version: string };
export const draftKey = (id: string) => "study-draft:" + id;
export function savedDraft(part: StudyPart): NoteDraft | undefined {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(part.id)) || "null");
    if (
      d &&
      typeof d.text === "string" &&
      typeof d.title === "string" &&
      typeof d.version === "string" &&
      (d.title !== part.title || d.text !== part.text)
    )
      return d;
  } catch {}
}

// Map a box inside an inserted clipping back to the source PDF coordinates.
function imageBox(image: Element, bounds: Rect, source: SelectionRef) {
  const { left, top, width, height } = image.getBoundingClientRect();
  const [x0, y0, x1, y1] = source.rect!;
  const point = (x: number, y: number) => {
    const u = Math.min(1, Math.max(0, (x - left) / width));
    const v = Math.min(1, Math.max(0, (y - top) / height));
    const [a, b] =
      source.rotation === 90
        ? [v, u]
        : source.rotation === 180
          ? [1 - u, v]
          : source.rotation === 270
            ? [1 - v, 1 - u]
            : [u, 1 - v];
    return [x0 + a * (x1 - x0), y0 + b * (y1 - y0)];
  };
  return normalizedRect(point(bounds[0], bounds[1]), point(bounds[2], bounds[3]));
}

export function NoteArticle({
  reader,
  className,
  parts,
  note,
  children,
}: {
  reader: Reader;
  className: string;
  parts?: StudyPart[];
  note?: LearningNote;
  children: ReactNode;
}) {
  const show = (text: string, x: number, y: number, origin: Element, box?: Rect) => {
    const section = origin.closest<HTMLElement>("[data-study-section]")?.dataset;
    const clip = origin.closest<HTMLElement>("[data-study-clip]")?.dataset.studyClip;
    const source = clip
      ? parts?.find((s) => s.id === section?.studySection)?.clips.find((c) => c.id === clip)?.anchor
      : note?.anchor;
    const doc = reader.documents.find((d) => d.id === (source?.documentId || note?.documentId)) || reader.doc;
    if (!doc) return;
    const anchor = source?.documentId === doc.id ? source : undefined;
    const rect =
      box && anchor?.rect && origin.matches("img[data-note-image]") ? imageBox(origin, box, anchor) : undefined;
    if (!rect && !text.trim()) return;
    requestPointer({
      selection: {
        id: crypto.randomUUID(),
        kind: rect ? "rectangle" : "answer",
        documentId: doc.id,
        documentName: doc.name,
        page: anchor?.page || Number(section?.studyPage) || doc.page,
        rotation: anchor?.rotation ?? doc.rotation,
        rect,
        text,
      },
      position: { x, y: y + 10 },
    });
  };
  return (
    <SelectableArticle className={className} mode={reader.pointerMode} show={show}>
      {children}
    </SelectableArticle>
  );
}

function Clip({ clip, navigate }: { clip: StudyClip; navigate: Jump }) {
  const a = clip.anchor;
  return (
    <aside className="study-clip" data-study-clip={clip.id}>
      <strong>{clip.title || "我的摘录"}</strong>
      {a?.kind === "rectangle" && (a.image || a.rect) && (
        <img
          data-note-image=""
          loading="lazy"
          alt={clip.title || "框选内容"}
          src={
            a.image ? "/api/attachments/" + a.image : renderUrl(a.documentId, a.page, a.rotation, a.rect, true)
          }
        />
      )}
      <RichAnswer text={clip.text} sources={new Map(clip.sources.map((s) => [s.id, s]))} navigate={navigate} />
      {a && !a.guideRevisionId && !a.guideConversationId && (
        <button onClick={() => navigate(a.page, a.documentId, a.rect, a.rects)}>
          原文 · 第 {a.page} 页 ↗
        </button>
      )}
    </aside>
  );
}

export const StudyBody = memo(function StudyBody({
  content,
  clips = [],
  navigate,
  mark,
}: {
  content: StudyContent;
  clips?: StudyClip[];
  navigate: Jump;
  mark?: string;
}) {
  const pieces = content.text.split(clipPattern);
  return (
    <div className="answer answer-v2 study-copy">
      {pieces.map((text, i) => {
        if (i % 2 === 0) return <RichAnswer key={i} text={text} navigate={navigate} />;
        const clip = clips.find((c) => c.id === text);
        return clip ? (
          <Clip key={i} clip={clip} navigate={navigate} />
        ) : (
          <span key={i} className="muted">
            摘录待载入
          </span>
        );
      })}
      {mark && <small className="muted">{mark}</small>}
    </div>
  );
});

export function PageLinks({
  pages,
  scope,
  name,
  navigate,
}: {
  pages: number[];
  scope: StudyScope;
  name: string;
  navigate: Jump;
}) {
  const sources: Source[] = pages.map((page) => ({
    page,
    id: "study-" + page,
    documentId: scope.documentId,
    documentName: name,
    text: "",
    image: true,
  }));
  if (!sources.length) return null;
  return (
    <Citation source={sources[0]} sources={sources.length > 1 ? sources : undefined} navigate={navigate}>
      <Icon name="file" size={13} /> 第 {pageRanges(pages)} 页
    </Citation>
  );
}

export function SectionEditor({
  part,
  notes,
  onSave,
  onClose,
}: {
  part: StudyPart;
  notes: LearningNote[];
  onSave: (draft: NoteDraft) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<NoteDraft>(
    () => savedDraft(part) || { title: part.title, text: part.text, version: part.version },
  );
  const [inserting, setInserting] = useState(false),
    [query, search] = useState("");
  const [status, setStatus] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const cursor = useRef<number | undefined>(undefined);
  // Keep stable attachment IDs in storage and short, editable references on the page.
  const clipIds = useRef<string[]>([]);
  const marker = (id: string) => {
    if (!clipIds.current.includes(id)) clipIds.current.push(id);
    return "⟦摘录 " + (clipIds.current.indexOf(id) + 1) + "⟧";
  };
  const display = draft.text.replace(clipPattern, (_, id) => marker(id));
  const encode = (value: string) =>
    value.replace(/⟦摘录 (\d+)⟧/g, (whole, index) => {
      const id = clipIds.current[Number(index) - 1];
      return id ? clipToken(id) : whole;
    });
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.closest(".study-edit")?.scrollIntoView({ block: "nearest" });
  }, []);
  const stale = draft.version !== part.version;
  function update(patch: Partial<NoteDraft>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    try {
      localStorage.setItem(draftKey(part.id), JSON.stringify(next));
      setStatus("草稿已保存");
    } catch {
      setStatus("请点击保存");
    }
  }
  async function save() {
    if (stale || busy || !draft.title.trim()) return;
    setBusy(true);
    setError("");
    try {
      await onSave(draft);
      localStorage.removeItem(draftKey(part.id));
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function insert(n: LearningNote) {
    const offset = cursor.current ?? display.length;
    const token = "\n\n" + marker(n.id) + "\n\n";
    update({ text: encode(display.slice(0, offset) + token + display.slice(offset)) });
    setInserting(false);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(offset + token.length, offset + token.length);
    });
  }
  const options = notes.filter(
    (n) => !n.deletedAt && (n.title + "\n" + n.text).toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <div
      className="study-edit"
      data-no-pick=""
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          void save();
        }
      }}
    >
      <input
        aria-label="小节标题"
        value={draft.title}
        disabled={busy}
        onChange={(e) => update({ title: e.target.value })}
      />
      {stale && (
        <div className="study-warning" role="alert">
          此节已更新，本机草稿仍保留。
          <details>
            <summary>查看最新正文</summary>
            <div className="study-plain">
              {part.title}
              {"\n"}
              {part.text}
            </div>
          </details>
          <button onClick={() => update({ version: part.version })}>已核对，继续编辑草稿</button>
        </div>
      )}
      <textarea
        ref={input}
        aria-label="小节正文"
        value={display}
        disabled={busy}
        rows={Math.min(22, Math.max(8, draft.text.split("\n").length + 3))}
        onChange={(e) => update({ text: encode(e.target.value) })}
        onBlur={(e) => (cursor.current = e.currentTarget.selectionStart)}
      />
      {draft.text.includes("⟦摘录·") && (
        <div className="study-inserted">
          {[...draft.text.matchAll(clipPattern)].map(([token, id], i) => (
            <small key={i}>
              {marker(id)}{" "}
              {part.clips.find((c) => c.id === id)?.title || notes.find((n) => n.id === id)?.title || "摘录"}{" "}
              <button
                aria-label="移除插入的摘录"
                onClick={() => update({ text: draft.text.replace(token, "") })}
              >
                ×
              </button>
            </small>
          ))}
        </div>
      )}
      {inserting && (
        <div className="study-pick">
          <input
            autoFocus
            placeholder="搜索摘录和收藏…"
            aria-label="搜索可插入的摘录"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {options.map((n) => (
            <button key={n.id} onClick={() => insert(n)}>
              <strong>{n.title || "无标题笔记"}</strong>
              <small>
                {n.anchor?.page ? "第 " + n.anchor.page + " 页 · " : ""}
                {plainPreview(n.text).slice(0, 48) || "图片"}
              </small>
            </button>
          ))}
          {!options.length && (
            <p className="muted">
              {query ? "没有匹配的摘录" : "选中文字、框选图表或收藏回答后，可在这里插入。"}
            </p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="study-warning">
          {error}
        </p>
      )}
      <div className="study-row">
        <button onClick={() => setInserting((v) => !v)} aria-expanded={inserting}>
          <Icon name="plus" size={14} />
          插入摘录
        </button>
        <small>{status}</small>
        <span className="flex-space" />
        <button
          disabled={busy}
          onClick={() => {
            localStorage.removeItem(draftKey(part.id));
            onClose();
          }}
        >
          取消
        </button>
        <button className="primary" disabled={busy || stale || !draft.title.trim()} onClick={save}>
          {busy ? "保存中" : "保存"}
        </button>
      </div>
    </div>
  );
}

export function PartHistory({
  part,
  scope,
  navigate,
  onRestore,
  onClose,
}: {
  part: StudyPart;
  scope: StudyScope;
  navigate: Jump;
  onRestore: (version: string) => Promise<void>;
  onClose: () => void;
}) {
  const [versions, set] = useState<StudyPart[]>([]),
    [selected, choose] = useState(1),
    [compare, toggle] = useState(false),
    [restoring, setRestoring] = useState(false),
    [error, fail] = useState("");
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({
      documentId: scope.documentId,
      ...(scope.courseId ? { courseId: scope.courseId } : {}),
    });
    api<StudyPart[]>("/study/" + part.id + "/history?" + params, { signal: controller.signal })
      .then(set)
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message);
      });
    return () => controller.abort();
  }, [part.version, part.id, scope.documentId, scope.courseId]);
  useEffect(() => {
    if (versions.length) root.current?.scrollIntoView({ block: "start" });
  }, [versions]);
  const old = versions[selected];
  return (
    <div className="study-history" ref={root}>
      <div className="study-row">
        <strong>本节历史</strong>
        <span className="flex-space" />
        <button onClick={onClose}>关闭</button>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !old ? (
        <p className="muted">{versions.length ? "当前是第一个版本" : "正在读取…"}</p>
      ) : (
        <>
          <select aria-label="选择历史版本" value={selected} onChange={(e) => choose(Number(e.target.value))}>
            {versions.map((v, i) =>
              i ? (
                <option value={i} key={v.version}>
                  第 {versions.length - i} 版 · {new Date(v.savedAt).toLocaleString()}
                </option>
              ) : null,
            )}
          </select>
          <div className="study-row">
            <button aria-pressed={compare} onClick={() => toggle(!compare)}>
              {compare ? "查看正文" : "对比当前"}
            </button>
            <span className="flex-space" />
            <small>恢复后保留当前版本</small>
          </div>
          <h3>{old.title}</h3>
          {compare ? (
            <DiffText before={part.text} after={old.text} afterLabel="历史版本" />
          ) : (
            <StudyBody content={old} clips={old.clips} navigate={navigate} />
          )}
          <button
            className="primary"
            disabled={restoring}
            onClick={() => {
              setRestoring(true);
              onRestore(old.version)
                .then(onClose)
                .catch((e) => fail(e.message))
                .finally(() => setRestoring(false));
            }}
          >
            恢复此版本
          </button>
        </>
      )}
    </div>
  );
}

export function DiffText({
  before,
  after,
  afterLabel = "新稿",
}: {
  before: string;
  after: string;
  afterLabel?: string;
}) {
  const a = before.replace(clipPattern, "【个人摘录】").split("\n"),
    b = after.replace(clipPattern, "【个人摘录】").split("\n");
  const incoming = new Set(b),
    old = new Set(a);
  return (
    <div className="study-diff">
      <div>
        <strong>当前正文</strong>
        {a.map((line, i) => (
          <Fragment key={i}>
            {incoming.has(line) ? line : <del>{line}</del>}
            {"\n"}
          </Fragment>
        ))}
      </div>
      <div>
        <strong>{afterLabel}</strong>
        {b.map((line, i) => (
          <Fragment key={i}>
            {old.has(line) ? line : <ins>{line}</ins>}
            {"\n"}
          </Fragment>
        ))}
      </div>
    </div>
  );
}
