import type { KnowledgeRevision, Turn, Source } from "./types.ts";

export const guideStyles = {
  standard: "简明回答",
  short: "考前速背",
  detailed: "展开讲解",
  original: "忠于课件",
};
export type GuideStyle = keyof typeof guideStyles;

// Preserve Markdown fences and use repeated heading numbers as stable anchors.
export function guideSections(text: string) {
  const parts: { key: string; title: string; text: string; index: boolean }[] = [];
  let start = 0,
    title = "导读",
    fence = "";
  const counts = new Map<string, number>();
  function emit(end: number) {
    const body = text.slice(start, end).trim();
    if (!body) return;
    const count = counts.get(title) || 0;
    counts.set(title, count + 1);
    parts.push({ key: title + "#" + count, title, text: body, index: /考题逐题索引/.test(title) });
  }
  for (const m of text.matchAll(/^([ \t]*`{3,}|[ \t]*~{3,}|##[ \t]+.+$)/gm)) {
    const line = m[0].trim();
    if (!line.startsWith("##")) {
      if (!fence) fence = line;
      else if (line.startsWith(fence)) fence = "";
    } else if (!fence) {
      emit(m.index);
      start = m.index;
      title = line.slice(2).trim();
    }
  }
  emit(text.length);
  return parts;
}

export function compareGuides(before: string, after: string) {
  const old = guideSections(before),
    next = guideSections(after);
  const keys = [...new Set([...next, ...old].map((p) => p.key))];
  return keys
    .map((key) => ({ key, before: old.find((p) => p.key === key), after: next.find((p) => p.key === key) }))
    .filter((change) => change.before?.text !== change.after?.text);
}

export function referenced(text: string, sources: Source[]) {
  const ids = new Set(Array.from(text.matchAll(/\]\(source:([^\s)]+)\)/g), (m) => m[1]));
  return [...new Map(sources.filter((s) => ids.has(s.id)).map((s) => [s.id, s])).values()];
}

// The reader needs the cited pages, not every page examined during generation.
export function guideForView(r: KnowledgeRevision): KnowledgeRevision {
  if (r.kind !== "guide") return r;
  return {
    ...r,
    // The rendered question index is already included in the final Markdown.
    questions: undefined,
    frameworkSources: referenced(r.summary, [
      ...(r.frameworkSources || []),
      ...r.pages.flatMap((p) => p.sources || []),
      ...r.chapters.flatMap((c) => c.sources || []),
    ]),
    pages: [],
    chapters: r.chapters.map((c) => ({ ...c, sources: [] })),
  };
}
export function guideTurnForView(t: Turn): Turn {
  const s = t.snapshot;
  return {
    ...t,
    snapshot: {
      ...s,
      knowledgeSnapshot: undefined,
      aiContext: undefined,
      noteSnapshot: undefined,
      assistantSnapshot: undefined,
      sources: [],
    },
    toolSources: referenced(t.answer, [...s.sources, ...(t.toolSources || [])]),
  };
}

// Chunk unusually long sections at paragraph boundaries. Keep fences, display maths
// and adjacent list items intact. Anchors in headings still address the first chunk.
export function readingBlocks(text: string) {
  if (text.length < 3400) return [text];
  const out: string[] = [];
  let start = 0,
    fence = "",
    math = false;
  for (const line of text.matchAll(/^.*$/gm)) {
    const value = line[0].trim(),
      marker = /^(`{3,}|~{3,})/.exec(value)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = "";
      continue;
    }
    if (fence) continue;
    if ((value.match(/\$\$/g)?.length || 0) % 2) math = !math;
    if (
      !value &&
      !math &&
      line.index - start >= 2000 &&
      !/^\s*(?:\d+[.)]|[-*+>])\s/.test(text.slice(line.index, line.index + 32))
    ) {
      out.push(text.slice(start, line.index).trim());
      start = line.index;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}
