import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, realpath, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";

export const textRenderVersion = "text-pdf-v1";
const require = createRequire(import.meta.url);
export function decodeDocument(bytes: Buffer) {
  if (bytes.length > 1 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le", { fatal: true }).decode(bytes);
  if (bytes.length > 1 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be", { fatal: true }).decode(bytes);
  if (bytes.includes(0)) throw Error("文本包含二进制内容；请使用 UTF-8、GB18030 或带 BOM 的 UTF-16 文本");
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { try { return new TextDecoder("gb18030", { fatal: true }).decode(bytes); } catch { throw Error("无法识别文本编码，请另存为 UTF-8 后导入"); } }
}
const imageMime: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
export interface TextAssets { images: Record<string, string>; notices: string[]; digest: string }
export async function collectTextAssets(bytes: Buffer, format: string, source?: { file: string; root: string }): Promise<TextAssets> {
  const images: Record<string, string> = {}, notices: string[] = [], digest = createHash("sha256");
  if (format === "txt") return { images, notices, digest: "" };
  // Run the same Markdown parser as rendering; this also handles reference-style images.
  const urls = new Set<string>();
  renderToStaticMarkup(<Markdown remarkPlugins={[remarkGfm, remarkMath]} urlTransform={url => url} components={{ img: p => { if (typeof p.src === "string") urls.add(p.src); return null; } }}>{decodeDocument(bytes)}</Markdown>);
  const root = source ? await realpath(source.root) : undefined;
  for (const url of urls) {
    if (/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(url)) { images[url] = url; continue; }
    if (!source || !root || /^[a-z][a-z0-9+.-]*:|^[/\\]/i.test(url)) { notices.push(`图片未载入：${url.slice(0, 120)}。可通过资料目录导入本地相对图片。`); continue; }
    try {
      const candidate = await realpath(path.resolve(path.dirname(source.file), decodeURIComponent(url.split(/[?#]/)[0])));
      const relative = path.relative(root, candidate);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw Error("图片不在资料目录内");
      const mime = imageMime[path.extname(candidate).toLowerCase()];
      if (!mime) throw Error("图片格式不支持");
      const raw = await readFile(candidate);
      images[url] = `data:${mime};base64,${raw.toString("base64")}`;
      digest.update(url).update(raw);
    } catch { notices.push(`图片无法读取：${url.slice(0, 120)}`); digest.update(`missing:${url}`); }
  }
  return { images, notices: [...new Set(notices)], digest: source && urls.size ? digest.digest("hex") : "" };
}
export function documentInputHash(bytes: Buffer, assets?: TextAssets, format?: string) {
  const hash = createHash("sha256").update(bytes);
  if (assets) hash.update(`\0render:${textRenderVersion}:${format === "txt" ? "txt" : "markdown"}`);
  if (assets?.digest) hash.update(`\0assets:${assets.digest}`);
  return hash.digest("hex");
}
export function documentBrowser() {
  return [process.env.LECTURE_BROWSER_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", chromium.executablePath()].find(p => p && existsSync(p));
}
export async function saveTextAssets(dir: string, hash: string, assets: TextAssets) {
  await mkdir(path.join(dir, "document-assets"), { recursive: true });
  await writeFile(path.join(dir, "document-assets", `${hash}.json`), JSON.stringify(assets));
}
export async function renderTextDocument(input: string, output: string, signal: AbortSignal) {
  const executablePath = documentBrowser();
  if (!executablePath) throw Error("未找到文档排版浏览器，请安装 Edge 或 Chrome，或设置 LECTURE_BROWSER_PATH");
  const text = decodeDocument(await readFile(input));
  const assetsFile = path.join(path.dirname(path.dirname(input)), "document-assets", `${path.parse(input).name}.json`);
  const assets: TextAssets = existsSync(assetsFile) ? JSON.parse(await readFile(assetsFile, "utf8")) : { images: {}, notices: [], digest: "" };
  const markdown = path.extname(input).toLowerCase() !== ".txt";
  const body = renderToStaticMarkup(markdown ? <Markdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} urlTransform={url => url} components={{
    img: ({ src, alt }) => typeof src === "string" && assets.images[src] ? <img src={assets.images[src]} alt={alt || ""} /> : <span className="missing-image">[图片未载入：{alt || "图片"}]</span>,
    a: ({ href, children }) => /^https?:\/\//i.test(href || "") ? <a href={href}>{children}</a> : <span>{children}</span>,
  }}>{text}</Markdown> : <div className="plain-text">{text}</div>);
  const katexDir = path.dirname(require.resolve("katex/package.json"));
  let css = await readFile(path.join(katexDir, "dist/katex.min.css"), "utf8");
  const fontUrls = [...new Set([...css.matchAll(/url\(([^)]+)\)/g)].map(m => m[1]))];
  for (const url of fontUrls) {
    const clean = url.replace(/["']/g, "");
    const font = await readFile(path.join(katexDir, "dist", clean));
    css = css.split(`url(${url})`).join(`url(data:font/${path.extname(clean).slice(1)};base64,${font.toString("base64")})`);
  }
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css}\n@page{size:A4;margin:18mm 17mm 20mm}body{font-family:"Microsoft YaHei","Noto Sans CJK SC",sans-serif;font-size:11pt;line-height:1.65;color:#202520;overflow-wrap:anywhere}h1,h2,h3,h4{break-after:avoid}img{max-width:100%;max-height:230mm;object-fit:contain}table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:5px}pre{white-space:pre-wrap;background:#f4f4f2;padding:10px}blockquote{border-left:3px solid #bbb;margin-left:0;padding-left:12px}.plain-text{white-space:pre-wrap}.missing-image{color:#795b46}.katex-display{overflow:hidden}tr,figure{break-inside:avoid}a{color:inherit}</style><body>${body}</body></html>`;
  signal.throwIfAborted();
  const browser = await chromium.launch({ executablePath, headless: true });
  const abort = () => { void browser.close().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    const page = await browser.newPage();
    await page.route("**/*", route => /^data:|^about:/.test(route.request().url()) ? route.continue() : route.abort());
    await page.setContent(html, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    await page.pdf({ path: output, format: "A4", printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: '<div style="width:100%;font-size:9px;text-align:center;color:#777"><span class="pageNumber"></span> / <span class="totalPages"></span></div>' });
    signal.throwIfAborted();
  } finally { signal.removeEventListener("abort", abort); await browser.close(); }
}
