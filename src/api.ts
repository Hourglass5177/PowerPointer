let csrf = "";
export async function bootstrap() {
  const r = await fetch("/api/bootstrap");
  csrf = (await r.json()).csrf;
}
export async function api<T = any>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const r = await fetch("/api" + url, {
    ...options,
    headers: {
      ...(options.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      "X-Lecture-Token": csrf,
      ...options.headers,
    },
  }).catch((e: unknown) => {
    if (options.signal?.aborted) throw Error("已取消等待");
    // fetch reports an unreachable server only as a TypeError with an English message.
    if (e instanceof TypeError)
      throw Error("无法连接本地服务，请确认启动窗口仍在运行后重试");
    throw e;
  });
  if (!r.ok) {
    let message = "请求失败";
    let diagnostics: unknown;
    try {
      const body = await r.json();
      message = body.error || message;
      diagnostics = body.diagnostics;
    } catch {}
    throw Object.assign(Error(message), { status: r.status, diagnostics });
  }
  return r.json();
}
export function renderUrl(
  id: string,
  page: number,
  rotation = 0,
  rect?: number[],
  thumb = false,
) {
  return `/api/documents/${id}/render?page=${page}&rotation=${rotation}${rect ? "&rect=" + encodeURIComponent(JSON.stringify(rect)) : ""}${thumb ? "&thumb=1" : ""}`;
}
