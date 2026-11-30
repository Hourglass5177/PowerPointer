import { createCanvas, DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import type { Rect } from "../shared/types.ts";
import { clampPixelRect } from "../shared/geometry.ts";
Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
export const pdfOperators = pdfjs.OPS;
const imageWork = new Map<string, Promise<Buffer>>();
export async function cachedPageImage(dir: string, id: string, page: number) {
  if (!/^[a-f0-9]{64}$/.test(id) || !Number.isInteger(page) || page < 1) throw Error("无效的页面缓存路径");
  const folder = path.join(dir, "page-images"), file = path.join(folder, `${id}-${page}-300dpi.png`);
  try { return await readFile(file); } catch {}
  let work = imageWork.get(file);
  if (!work) {
    work = (async () => { const bytes = await renderPage(path.join(dir, "pdfs", `${id}.pdf`), page, 0, undefined); await mkdir(folder, { recursive: true }); await writeFile(file, bytes); return bytes; })().finally(() => imageWork.delete(file));
    imageWork.set(file, work);
  }
  return work;
}
const require = createRequire(import.meta.url);
export const pdfAssets = path.dirname(
  require.resolve("pdfjs-dist/package.json"),
);
const assetDir = (name: string) =>
  path.join(pdfAssets, name).replaceAll("\\", "/") + "/";
export async function openPdf(file: string) {
  return pdfjs.getDocument({
    data: new Uint8Array(await readFile(file)),
    useSystemFonts: true,
    cMapUrl: assetDir("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: assetDir("standard_fonts"),
    wasmUrl: assetDir("wasm"),
  }).promise;
}
export async function renderPage(
  file: string,
  pageNum: number,
  rotation = 0,
  rect?: Rect,
  maxSide = 0,
  dpi = 300,
) {
  const pdf = await openPdf(file);
  try {
    return await renderPdfPage(pdf, pageNum, rotation, rect, maxSide, dpi);
  } finally { await pdf.destroy(); }
}
export async function renderPdfPage(pdf: Awaited<ReturnType<typeof openPdf>>, pageNum: number, rotation = 0, rect?: Rect, maxSide = 0, dpi = 300) {
    const p = await pdf.getPage(pageNum);
    try {
    const base = p.getViewport({
      scale: 1,
      rotation: (p.rotate + rotation) % 360,
    });
    const scale = maxSide > 0 ? maxSide / Math.max(base.width, base.height) : dpi / 72;
    const viewport = p.getViewport({
      scale,
      rotation: (p.rotate + rotation) % 360,
    });
    const canvas = createCanvas(
      Math.ceil(viewport.width),
      Math.ceil(viewport.height),
    );
    await p.render({
      canvas: canvas as any,
      canvasContext: canvas.getContext("2d") as any,
      viewport,
    }).promise;
    if (!rect) return canvas.toBuffer("image/png");
    const r = clampPixelRect(
      viewport.convertToViewportRectangle(rect),
      canvas.width,
      canvas.height,
    );
    const w = r[2] - r[0],
      h = r[3] - r[1];
    if (w < 2 || h < 2) throw Error("框选范围太小或超出页面");
    const crop = createCanvas(w, h);
    crop.getContext("2d").drawImage(canvas, r[0], r[1], w, h, 0, 0, w, h);
    return crop.toBuffer("image/png");
  } finally {
    p.cleanup();
  }
}
