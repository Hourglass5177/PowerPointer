import { useEffect, useMemo, useState } from "react";
import type { Reader } from "./useReader.ts";
import type { KnowledgeRevision, Source } from "../shared/types.ts";
import { compareGuides, guideSections } from "../shared/guide-view.ts";
import { api, renderUrl } from "./api.ts";
import { Icon } from "./controls.tsx";
import { RichAnswer } from "./RichAnswer.tsx";
import { sourceMap } from "./GuideText.tsx";

export function SourcePanel({
  source: s,
  r,
  attach,
  other,
  pick,
}: {
  source: Source;
  r: Reader;
  attach: (text: string) => void;
  other: Source[];
  pick: (s: Source) => void;
}) {
  const [page, setPage] = useState(s.page),
    [zoom, setZoom] = useState(false),
    [retry, setRetry] = useState(0),
    [failed, setFailed] = useState(false);
  const doc = r.documents.find((d) => d.id === s.documentId),
    home = page === s.page;
  const turn = (n: number) => {
    setPage(n);
    setFailed(false);
    setZoom(false);
  };
  return (
    <section className="guide-source-panel">
      <strong>{s.documentName || doc?.name || "来源资料"}</strong>
      {!s.deleted && doc && (
        <>
          <div className="guide-source-tools">
            <button aria-label="上一页" disabled={page <= 1} onClick={() => turn(page - 1)}>
              <Icon name="left" size={15} />
            </button>
            <button onClick={() => turn(s.page)} title="回到引用页">
              {page} / {doc.pages} 页{!home && " · 回原页"}
            </button>
            <button aria-label="下一页" disabled={page >= doc.pages} onClick={() => turn(page + 1)}>
              <Icon name="right" size={15} />
            </button>
            <button onClick={() => setZoom(!zoom)}>{zoom ? "适应宽度" : "放大"}</button>
          </div>
          {failed ? (
            <button
              onClick={() => {
                setRetry(retry + 1);
                setFailed(false);
              }}
            >
              页面加载失败，点击重试
            </button>
          ) : (
            <div className="guide-page-image">
              <img
                key={page + ":" + retry}
                alt={"课件第 " + page + " 页"}
                src={renderUrl(doc.id, page)}
                style={{ width: zoom ? "190%" : "100%" }}
                onError={() => setFailed(true)}
                onClick={() => setZoom(!zoom)}
              />
            </div>
          )}
          <button
            className="source-open"
            onClick={() => r.navigateSource(page, doc.id, home ? s.rect : undefined, home ? s.rects : undefined)}
          >
            在课件中查看 <Icon name="open" size={14} />
          </button>
        </>
      )}
      {s.deleted && <p>原资料已移除，以下为引用时的摘录。</p>}
      {s.text && (
        <>
          <h4>原文摘录 · 第 {s.page} 页</h4>
          <p>{s.text}</p>
          <button onClick={() => attach((s.documentName || "课件") + " · 第 " + s.page + " 页\n" + s.text)}>
            引用到对话
          </button>
        </>
      )}
      {other.length > 1 && (
        <label>
          切换出处
          <select value={s.id} onChange={(e) => pick(other.find((v) => v.id === e.target.value)!)}>
            {other.map((v) => (
              <option key={v.id} value={v.id}>
                {v.documentName} · 第 {v.page} 页
              </option>
            ))}
          </select>
        </label>
      )}
    </section>
  );
}
export function GuideChanges({
  base,
  other,
  r,
  adopt,
  busy,
}: {
  base: KnowledgeRevision;
  other: KnowledgeRevision;
  r: Reader;
  adopt: (key: string) => void;
  busy: boolean;
}) {
  const changes = useMemo(() => compareGuides(base.summary, other.summary), [base, other]);
  const maps = useMemo(() => [sourceMap(base), sourceMap(other)], [base, other]);
  const [chosen, choose] = useState("");
  const item = changes.find((change) => change.key === chosen) || changes[0];
  if (!item) return <p>两版正文相同。</p>;
  return (
    <section className="guide-compare">
      <label>
        {changes.length} 处章节变化
        <select aria-label="选择变化章节" value={item.key} onChange={(e) => choose(e.target.value)}>
          {changes.map((change) => (
            <option key={change.key} value={change.key}>
              {!change.before ? "新增 · " : !change.after ? "移除 · " : ""}
              {(change.after || change.before)?.title}
            </option>
          ))}
        </select>
      </label>
      {item.before &&
        item.after &&
        !item.before.index &&
        other.publication === "draft" &&
        other.state === "completed" &&
        other.baseRevisionId === base.id && (
          <button disabled={busy} onClick={() => adopt(item.key)}>
            仅采用这一节
          </button>
        )}
      {[item.before, item.after].map(
        (p, i) =>
          p && (
            <div key={i} className="guide-article answer answer-v2">
              <b>{i ? "所选版本" : "当前总览"}</b>
              <RichAnswer text={p.text} sources={maps[i]} navigate={r.navigateSource} />
            </div>
          ),
      )}
    </section>
  );
}
export type GuideHit = { chat: string; turn: string; question: boolean; excerpt: string };
export function GuideSearch({
  course,
  query,
  view,
  pick,
  go,
}: {
  course: string;
  query: string;
  view?: KnowledgeRevision;
  pick: (hit: GuideHit) => void;
  go: (i: number) => void;
}) {
  const [hits, setHits] = useState<GuideHit[]>([]),
    [error, fail] = useState("");
  useEffect(() => {
    let stale = false;
    const timeout = setTimeout(() => {
      api<GuideHit[]>("/courses/" + course + "/guide-search?q=" + encodeURIComponent(query))
        .then((items) => {
          if (!stale) {
            setHits(items);
            fail("");
          }
        })
        .catch((e) => !stale && fail(e.message));
    }, 200);
    return () => {
      clearTimeout(timeout);
      stale = true;
    };
  }, [course, query]);
  const list = guideSections(view?.summary || "")
    .map((p, i) => ({ ...p, i }))
    .filter((p) => p.text.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return (
    <>
      {list.map((p) => (
        <button key={p.i} onClick={() => go(p.i)}>
          <small>总览</small>
          {p.title}
        </button>
      ))}
      {hits.map((h) => (
        <button key={h.turn} onClick={() => pick(h)}>
          <small>{h.question ? "提问" : "回答"}</small>
          {h.excerpt}
        </button>
      ))}
      {error && <p>{error}</p>}
      {!list.length && !hits.length && !error && <p>未找到匹配的段落或对话</p>}
    </>
  );
}
