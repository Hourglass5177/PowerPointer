import type { Source } from "../shared/types.ts";
import type { Store } from "./store.ts";

export function documentEvidence(store: Store, documentIds: string[]): Source[] {
  return documentIds.flatMap(documentId => {
    const doc = store.document(documentId);
    if (!doc) throw Error("课件已移除，请按当前资料重新生成");
    const pages = new Map(store.pages(documentId).map(p => [p.page, p.text]));
    if (pages.size < doc.pages) throw Error(`《${doc.name}》仍在提取文本，请稍后生成`);
    return Array.from({ length: doc.pages }, (_, i) => {
      const page = i + 1, text = (pages.get(page) || "").replace(/\r\n/g, "\n").trim();
      return { id: `knowledge-${documentId.slice(0, 12)}-p${page}`, documentId, documentName: doc.name, page, text, image: text.replace(/\s/g, "").length < 40 };
    });
  });
}

/** Deduplicate content, never its citations. All original locations remain visible. */
export function evidencePacket(sources: Source[]) {
  const documents = [...new Map(sources.map(s => [s.documentId, { id: s.documentId, name: s.documentName }])).values()];
  const groups = new Map<string, { text: string; locations: { id: string; documentId: string; page: number; image?: boolean }[] }>();
  for (const s of sources) {
    const key = s.text || `image:${s.id}`;
    const group = groups.get(key) || { text: s.text, locations: [] };
    group.locations.push({ id: s.id, documentId: s.documentId, page: s.page, ...(s.image ? { image: true } : {}) });
    groups.set(key, group);
  }
  return JSON.stringify({ documents, content: [...groups.values()] });
}

/** One document identifier per file. Keep every citation and keep image order explicit. */
export function guidePacket(sources: Source[]) {
  const documents = new Map<string, { id: string; name?: string; pages: { sourceId: string; page: number; text?: string; image?: number; sameTextAs?: string }[] }>();
  const seen = new Map<string, string>();
  let image = 0;
  for (const source of sources) {
    const doc = documents.get(source.documentId) || { id: source.documentId, name: source.documentName, pages: [] };
    const same = source.text && seen.get(source.text);
    doc.pages.push({ sourceId: source.id, page: source.page, ...(source.image ? { image: ++image } : {}),
      ...(same ? { sameTextAs: same } : { text: source.text || undefined }) });
    if (!same && source.text) seen.set(source.text, source.id);
    documents.set(doc.id, doc);
  }
  return JSON.stringify([...documents.values()]);
}

/** Text capacity, not six-page teaching batches. Image-heavy files are bounded separately. */
export function evidenceBatches(sources: Source[], maxCharacters: number, maxImages = Infinity, maxPages = Infinity): Source[][] {
  const chunks: Source[][] = []; let batch: Source[] = [], size = 0, images = 0;
  const grouped = new Map<string, Source[]>();
  for (const source of sources) {
    const key = source.image ? source.id : source.text;
    const group = grouped.get(key) || []; group.push(source); grouped.set(key, group);
  }
  for (const group of grouped.values()) {
    const source = group[0];
    const parts = Math.max(1, Math.ceil(source.text.length / Math.max(1, maxCharacters - 600)));
    for (let i = 0; i < parts; i++) {
      const width = Math.ceil(source.text.length / parts);
      const part = { ...source, coverage: parts > 1 ? "excerpt" as const : source.coverage, text: source.text.slice(i * width, (i + 1) * width), image: !!source.image && i === 0 };
      const weight = part.text.length + 260 * group.length;
      if (batch.length && (size + weight > maxCharacters || images + Number(part.image) > maxImages || batch.length >= maxPages)) {
        chunks.push(batch); batch = []; size = 0; images = 0;
      }
      batch.push(...group.map(item => ({ ...item, text: part.text, image: part.image, coverage: part.coverage }))); size += weight; images += Number(part.image);
    }
  }
  if (batch.length) chunks.push(batch);
  return chunks;
}
