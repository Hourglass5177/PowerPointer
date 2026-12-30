import { useEffect, useMemo, useState } from "react";
import type { Reader } from "./useReader.ts";
import { api } from "./api.ts";
import type { Turn } from "../shared/types.ts";
import { sourceMap } from "../shared/chat.ts";
import { historyDocuments, historyPage, type HistoryDocument, type HistoryEntry } from "../shared/history.ts";
import { Icon } from "./controls.tsx";
import { RichAnswer } from "./RichAnswer.tsx";

const dateLabel = (date: string) =>
  new Date(date).toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function HistoryWorkspace({ r }: { r: Reader }) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [loading, setLoading] = useState(true);
  const [history, setHistory] = useState<HistoryEntry[]>([]),
    [query, setQuery] = useState(""),
    [historyCourse, setHistoryCourse] = useState(r.courseId),
    [historyDoc, setHistoryDoc] = useState(""),
    [view, setView] = useState<{ id: string; turns: Turn[] }>(),
    [version, reload] = useState(0);
  const docs = useMemo(() => new Map(r.documents.map((d) => [d.id, d])), [r.documents]);
  const courses = useMemo(() => new Map(r.courses.map((c) => [c.id, c])), [r.courses]);
  const sources = useMemo(() => sourceMap(view?.turns || []), [view]);
  const perform = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    setLoading(true);
    let cancelled = false;
    const timer = setTimeout(
      () => {
        void api<HistoryEntry[]>("/conversations?view=history&q=" + encodeURIComponent(query.trim()))
          .then((v) => {
            if (cancelled) return;
            setHistory(v.sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)));
            setMessage("");
          })
          .catch((e) => !cancelled && setMessage(e.message))
          .finally(() => !cancelled && setLoading(false));
      },
      query ? 180 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, version]);
  useEffect(() => {
    setHistoryCourse(r.courseId);
    setHistoryDoc("");
  }, [r.courseId]);
  useEffect(() => setView(undefined), [query, historyCourse, historyDoc]);

  const entries = history
    .filter((c) => !historyCourse || c.courseId === historyCourse)
    .map((c) => ({ c, files: historyDocuments(c, r.documents) }));
  const options = new Map<string, string>();
  for (const d of r.documents) {
    if (!historyCourse || courses.get(historyCourse)?.documentIds.includes(d.id)) options.set(d.id, d.name);
  }
  for (const { files } of entries) {
    for (const file of files) if (!options.has(file.id)) options.set(file.id, file.name);
  }
  const shown = entries.filter(({ files }) => !historyDoc || files.some((f) => f.id === historyDoc));

  const continueChat = async (c: HistoryEntry, file: Pick<HistoryDocument, "id" | "page">) => {
    if (c.archived) await r.patchConversation(c.id, { archived: false });
    const key = c.courseId ? "course-" + c.courseId : c.documentId;
    localStorage.setItem("lecture-conv-" + key, c.id);
    if ((c.courseId || "") === r.courseId && (c.courseId || file.id === r.docId)) r.setConversationId(c.id);
    r.openHistorySource(c.courseId, file.id, file.page);
    window.dispatchEvent(new Event("pointer:open-chat"));
  };
  const fileLink = (c: HistoryEntry, file: HistoryDocument) => {
    const name = docs.get(file.id)?.name || file.name;
    const alias = courses.get(c.courseId || "")?.displayNames?.[file.id];
    return (
      <button
        key={file.id}
        className="history-file"
        disabled={!docs.has(file.id)}
        title={[alias, name, historyPage(file.page)].filter(Boolean).join(" · ")}
        onClick={() => r.openHistorySource(c.courseId, file.id, file.page)}
      >
        <Icon name="file" size={16} />
        <span>{alias || name}</span>
        {file.page && <small>{historyPage(file.page)}</small>}
        {!docs.has(file.id) && <small>已删除</small>}
      </button>
    );
  };
  return (
    <main className="workspace-page history-page" aria-busy={loading}>
      <header className="page-heading">
        <h1>历史</h1>
      </header>
      {message && <p role="status">{message}</p>}
      <div className="history-filters">
        <input
          type="search"
          aria-label="搜索全部会话"
          placeholder="搜索课件、课程、标题或问答"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="按课程筛选历史"
          value={historyCourse}
          onChange={(e) => {
            setHistoryCourse(e.target.value);
            setHistoryDoc("");
          }}
        >
          <option value="">全部课程</option>
          {r.courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select aria-label="按课件筛选历史" value={historyDoc} onChange={(e) => setHistoryDoc(e.target.value)}>
          <option value="">全部课件</option>
          {historyDoc && !options.has(historyDoc) && <option value={historyDoc}>已选课件</option>}
          {[...options].map(([id, name]) => (
            <option key={id} value={id}>
              {courses.get(historyCourse)?.displayNames?.[id] || name}
              {docs.has(id) ? "" : "（已删除）"}
            </option>
          ))}
        </select>
      </div>
      {shown.map(({ c, files }) => {
        const course = courses.get(c.courseId || "");
        const open = view?.id === c.id;
        const preferred = files.find((d) => d.id === historyDoc);
        const ordered = preferred ? [preferred, ...files.filter((d) => d !== preferred)] : files;
        const fallback = course?.documentIds.find((id) => docs.has(id));
        const resume = ordered.find((d) => docs.has(d.id) && (!c.courseId || course?.documentIds.includes(d.id)))
          || (fallback ? { id: fallback } : undefined);
        return (
          <section key={c.id} className="history-entry">
            <div className="library-history-row">
              <div className="history-files">
                {ordered.slice(0, 2).map((file) => fileLink(c, file))}
                {ordered.length > 2 && (
                  <details>
                    <summary>另有 {ordered.length - 2} 份课件</summary>
                    {ordered.slice(2).map((file) => fileLink(c, file))}
                  </details>
                )}
              </div>
              <button
                className="history-summary"
                aria-expanded={open}
                disabled={busy}
                onClick={() =>
                  open
                    ? setView(undefined)
                    : void perform(async () => {
                        setView({ id: c.id, turns: await api(`/conversations/${c.id}/turns`) });
                      })
                }
              >
                <strong>
                  {c.title} <Icon name={open ? "up" : "down"} size={13} />
                </strong>
                {c.matchText && <span>{c.matchText}</span>}
                <small>
                  {[
                    course?.name,
                    c.turnCount && `${c.turnCount} 条问答`,
                    dateLabel(c.updatedAt || c.createdAt),
                    c.archived && "已归档",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </button>
              <div className="history-tools">
                <button
                  disabled={busy || !resume}
                  onClick={() => resume && void perform(() => continueChat(c, resume))}
                >
                  {c.archived ? "恢复并继续" : "继续"}
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await r.patchConversation(c.id, { archived: !c.archived });
                      reload((n) => n + 1);
                    })
                  }
                >
                  {c.archived ? "取消归档" : "归档"}
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      const impact = await api<{ turns: number }>(`/conversations/${c.id}/impact`);
                      if (confirm(`删除“${c.title}”和 ${impact.turns} 条问答？其他分支与已打开解释窗保留。`)) {
                        await r.deleteConversation(c.id);
                        if (open) setView(undefined);
                        reload((n) => n + 1);
                      }
                    })
                  }
                >
                  删除
                </button>
              </div>
            </div>
            {open && (
              <div className="history-view">
                <div className="course-section-heading">
                  <a href={`/api/conversations/${c.id}/export`} download>
                    导出对话
                  </a>
                  <button onClick={() => setView(undefined)}>收起</button>
                </div>
                {view.turns.map((t) => {
                  const id = t.snapshot.documentId || c.documentId;
                  const file = files.find((d) => d.id === id);
                  return (
                    <article className="answer answer-v2" key={t.id}>
                      {fileLink(c, { id, name: file?.name || "未命名课件", page: t.snapshot.page })}
                      <h4>{t.question}</h4>
                      <RichAnswer
                        text={t.answer}
                        sources={sources}
                        navigate={(page, doc, rect, rects) =>
                          r.openHistorySource(c.courseId, doc || id, page, rect, rects)
                        }
                      />
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
      {!loading && !shown.length && (
        <div className="workspace-empty">
          <h2>{query || historyDoc ? "没有找到匹配的会话" : "暂无会话"}</h2>
          {query || historyDoc || historyCourse ? (
            <button
              onClick={() => {
                setQuery("");
                setHistoryDoc("");
                setHistoryCourse("");
              }}
            >
              清除筛选
            </button>
          ) : (
            <p>阅读中的问答会保存在这里。</p>
          )}
        </div>
      )}
    </main>
  );
}
