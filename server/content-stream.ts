import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createInflate, createBrotliDecompress } from "node:zlib";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RequestHandler } from "express";

/** Spool incoming chunks before decoding, without a second complete byte buffer. */
export async function readStreamText(source: AsyncIterable<Uint8Array | string> | ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "powerpointer-content-"));
  const file = path.join(directory, "body");
  try {
    const iterable = Symbol.asyncIterator in source ? source : (async function* () {
      const reader = source.getReader();
      try { for (;;) { const { done, value } = await reader.read(); if (done) break; yield value; } }
      finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    })();
    await pipeline(Readable.from(iterable), createWriteStream(file), { signal });
    return await readFile(file, { encoding: "utf8", signal });
  } finally {
    await unlink(file).catch(() => {});
    await rmdir(directory).catch(() => {});
  }
}
export async function readRequestJson(req: IncomingMessage) {
  const encoding = String(req.headers["content-encoding"] || "identity");
  const transform = encoding === "gzip" ? createGunzip() : encoding === "deflate" ? createInflate() : encoding === "br" ? createBrotliDecompress() : undefined;
  if (encoding !== "identity" && !transform) throw Error("不支持的请求编码");
  const text = await readStreamText(transform ? req.pipe(transform) : req);
  return text.trim() ? JSON.parse(text) : {};
}
export const completeJsonBody: RequestHandler = async (req, _res, next) => {
  if (!/application\/(?:[\w.-]+\+)?json\b/i.test(String(req.headers["content-type"] || ""))) { next(); return; }
  try { req.body = await readRequestJson(req); next(); }
  catch (error) { next(Object.assign(error instanceof Error ? error : Error("请求内容无法读取"), { status: 400, type: error instanceof SyntaxError ? "entity.parse.failed" : undefined })); }
};
export function responseSignal(res: ServerResponse): AbortSignal {
  const controller = new AbortController();
  res.once("close", () => { if (!res.writableEnded) controller.abort(Error("请求已取消")); });
  return controller.signal;
}
