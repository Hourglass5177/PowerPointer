import { createCanvas, DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import type { Rect } from "../shared/types.ts";
import { clampPixelRect } from "../shared/geometry.ts";
Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
export const pdfOperators = pdfjs.OPS;
const imageWork = new Map<string, Promise<Buffer>>();
const pageCache = new Map<string, Buffer>();
let cachedBytes = 0;
const maxCachedBytes = 48 * 1024 * 1024;
export async function cachedPageImage(dir: string, id: string, page: number) {
  if (!/^[a-f0-9]{64}$/.test(id) || !Number.isInteger(page) || page < 1) throw Error("无效的页面缓存路径");
  const file = path.join(dir, "pdfs", id + ".pdf");
  const key = file + ":" + page;
  const cached = pageCache.get(key);
  if (cached) { pageCache.delete(key); pageCache.set(key, cached); return cached; }
  let work = imageWork.get(key);
  if (!work) {
    work = renderPage(file, page, 0).then(bytes => {
      if (bytes.length <= maxCachedBytes) {
        while (cachedBytes + bytes.length > maxCachedBytes) {
          const [first, old] = pageCache.entries().next().value!;
          pageCache.delete(first); cachedBytes -= old.length;
        }
        pageCache.set(key, bytes); cachedBytes += bytes.length;
      }
      return bytes;
    }).finally(() => imageWork.delete(key));
    imageWork.set(key, work);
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
