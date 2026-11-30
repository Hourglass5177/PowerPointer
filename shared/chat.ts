import type { Conversation, Source, Turn } from "./types.ts";

export function sourceMap(turns: Turn[], documentId?: string) {
  return new Map(
    turns
      .flatMap((t) => [...t.snapshot.sources, ...(t.toolSources || [])])
      .filter((s) => !documentId || s.documentId === documentId)
      .map((s) => [s.id, s]),
  );
}
export function citedSources(answer: string, sources: Map<string, Source>) {
  const ids = [...answer.matchAll(/\[[^\]]*\]\(source:([^\s)]+)\)/g)].map(
    (m) => m[1],
  );
  return [...new Set(ids)]
    .map((id) => sources.get(id))
    .filter((s): s is Source => !!s);
}
export function groupSources(sources: Source[]) {
  const documents = new Map<string, Map<number, Source>>();
  for (const source of sources) {
    let pages = documents.get(source.documentId);
    if (!pages) documents.set(source.documentId, (pages = new Map()));
    const previous = pages.get(source.page);
    if (!previous || (previous.deleted && !source.deleted)) pages.set(source.page, source);
  }
  return [...documents].map(([documentId, pages]) => {
    const sorted = [...pages.values()].sort((a, b) => a.page - b.page);
    const ranges: string[] = [];
    let start = sorted[0].page, end = start;
    const append = () => ranges.push(start === end ? String(start) : `${start}~${end}`);
    for (const source of sorted.slice(1)) {
      if (source.page === end + 1) end = source.page;
      else { append(); start = end = source.page; }
    }
    append();
    return { documentId, documentName: sorted.find(s => s.documentName)?.documentName,
      sources: sorted, pages: `P${ranges.join(", ")}`, deleted: sorted.every(s => s.deleted) };
  });
}
export function portableAnswer(
  answer: string,
  sources: Map<string, Source>,
  name: string,
) {
  return answer.replace(
    /\[([^\]]*)\]\(source:([^\s)]+)\)/g,
    (_m, label, id) => {
      const s = sources.get(id);
      return s
        ? `${label}（${s.documentName || name}，第 ${s.page} 页${s.deleted ? "，来源已删除" : ""}）`
        : label;
    },
  );
}
export function deletedSources(
  conversations: Pick<Conversation, "documentId" | "documentName">[],
  documents: { id: string }[],
) {
  const deleted = new Map<string, string>();
  for (const c of conversations)
    if (!documents.some((d) => d.id === c.documentId))
      deleted.set(c.documentId, c.documentName || deleted.get(c.documentId) || "未命名课件");
  return [...deleted].map(([id, name]) => ({ id, name }));
}
export function autoTitle(question: string) {
  return question.replace(/\s+/g, " ").trim().slice(0, 26) || "新会话";
}
