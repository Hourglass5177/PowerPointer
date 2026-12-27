import path from "node:path";
import { openPdf, pdfOperators as OPS } from "./pdf.ts";
import type { Store } from "./store.ts";
export interface IndexedPage { page: number; heading: string; characters: number; images: number; drawings: number; formula: boolean; visual: boolean }
export interface MaterialIndex { id: string; version: number; pages: IndexedPage[]; outline: string[] }
export async function materialIndex(store: Store, documentId: string, signal: AbortSignal, onPage?: (page: number) => void): Promise<MaterialIndex> {
  const saved = store.get<MaterialIndex>("materialIndex", documentId);
  if (saved?.version === 2) return saved;
  const pdf = await openPdf(path.join(store.dir, "pdfs", `${documentId}.pdf`));
  try {
    const texts = new Map(store.pages(documentId).map(p => [p.page, p.text]));
    const titles = (items: any[]): string[] => items.flatMap(i => [String(i.title), ...titles(i.items || [])]);
    const index: MaterialIndex = { id: documentId, version: 2, pages: [], outline: titles(await pdf.getOutline() || []) };
    for (let page = 1; page <= pdf.numPages; page++) {
      signal.throwIfAborted();
      const p = await pdf.getPage(page), text = texts.get(page) || "";
      const ops = await p.getOperatorList();
      const images = ops.fnArray.filter(op => [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject].includes(op)).length;
      const drawings = ops.fnArray.filter(op => op === OPS.constructPath).length;
      const characters = text.replace(/\s/g, "").length, formula = /[∑∫∏√∀∃⇒⇔]|\b(theorem|proof|lemma|automata|circuit)\b|定理|证明|电路|状态图|流程图/i.test(text);
      const titleOnly = characters < 75 && text.split(/\n/).filter(t => t.trim()).length < 5 && !formula;
      index.pages.push({ page, heading: text.trim().replace(/\s+/g, " "), characters, images, drawings, formula, visual: images > 0 && (characters < 30 || !titleOnly) || !titleOnly && (drawings > 12 || formula) });
      p.cleanup(); onPage?.(page);
    }
    return store.put("materialIndex", index);
  } finally { await pdf.destroy(); }
}
