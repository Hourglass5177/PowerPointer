import { PersistentKnowledgeRuntime } from "../server/knowledge-runtime.ts";
import { createReadingSession } from "../server/knowledge-sessions.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.ts";
import { AIConfig } from "../server/ai-config.ts";
import { AIRuntime } from "../server/ai-runtime.ts";
import { Codex } from "../server/codex.ts";
import { invokeProvider } from "../server/ai-provider.ts";
import { ContextArchive } from "../server/ai-context.ts";
import { DeferredTools } from "../server/deferred-tools.ts";
import { readRequestJson } from "../server/content-stream.ts";
import { ReadTools } from "../server/reader-tools.ts";
import { Scheduler } from "../server/scheduler.ts";
import { AILimitReached, ExecutionBudget } from "../shared/ai-policy.ts";
import { createMindMapSvg } from "../src/mindMapExport.ts";
import { layoutMindMap, validateMindMapNodes } from "../shared/mind-map.ts";
import type { AIConnection } from "../shared/ai.ts";
import type { Document, MindMap } from "../shared/types.ts";

const signal = () => new AbortController().signal;
function connection(url: string): AIConnection { return { id: "fixture", name: "Fixture", protocol: "compatible", baseUrl: url, enabled: true, models: [{ model: "fixture", displayName: "Fixture", isDefault: true, defaultReasoningEffort: "", supportedReasoningEfforts: [], capabilities: { tools: true, vision: true, reasoning: false } }], createdAt: "", updatedAt: "" }; }
function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "limits-regression-")), store = new Store(dir), codex = new Codex(dir), config = new AIConfig(store, codex, () => {});
  return { dir, store, config, close: async () => { await codex.shutdown(); store.close(); assert.ok(path.resolve(dir).startsWith(path.join(os.tmpdir(), "limits-regression-"))); rmSync(dir, { recursive: true, force: true }); } };
}
async function server(handle: (body: any, res: ServerResponse) => void | Promise<void>) {
  const http = createServer(async (req, res) => { try { await handle(await readRequestJson(req), res); } catch (error) { res.writeHead(500).end(String(error)); } });
  await new Promise<void>(resolve => http.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(http.address() as { port: number }).port}`, close: async () => { http.closeAllConnections(); await new Promise<void>(resolve => http.close(() => resolve())); } };
}
function answer(res: ServerResponse, text: string, reason = "stop", calls: any[] = []) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: text, ...(calls.length ? { tool_calls: calls.map((call, index) => ({ index, id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } : {}) } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: reason }] })}\n\n`);
}

test("超过旧 60 页和 9000 字符阈值，末页末段与冻结历史完整可读", async () => {
  const f = fixture();
  const doc: Document = { id: "a".repeat(64), name: "完整资料.pdf", pages: 81, indexedPages: 81, indexStatus: "ready", page: 1, rotation: 0, zoom: 1, createdAt: "" };
  f.store.put("document", doc);
  for (let page = 1; page <= doc.pages; page++) f.store.page(doc.id, page, `页${page} ` + "甲".repeat(10001) + ` 尾${page}`);
  f.store.put("context", { id: "11111111-1111-4111-8111-111111111111", turns: Array.from({ length: 32 }, (_, i) => ({ id: String(i), question: `冻结${i}`, answer: "正文".repeat(4000) + `历史尾${i}`, snapshot: { sources: [] } })) });
  const reader = new ReadTools(f.dir, { documentId: doc.id, page: 1, scope: "full", extraPages: [], textOnly: true, contextSnapshotId: "11111111-1111-4111-8111-111111111111" });
  try {
    const result = await reader.call("read_materials", { requests: [{ documentId: doc.id, pages: Array.from({ length: 81 }, (_, i) => i + 1) }] });
    const data = JSON.parse((result.content[0] as { text: string }).text);
    assert.equal(data.sources.length, 81); assert.ok(data.sources.at(-1).text.endsWith("尾81"));
    const history = await reader.call("search_history", { query: "冻结" });
    const saved = JSON.parse((history.content[0] as { text: string }).text);
    assert.equal(saved.turns.length, 32); assert.ok(saved.turns.at(-1).answer.endsWith("历史尾31"));
    await assert.rejects(reader.call("read_pages", { pages: [82] }), /范围/);
  } finally { reader.close(); await f.close(); }
});

test("原生任务超过 20 次请求和单响应 12 个工具，全部图像仍送入后续请求", async () => {
  const f = fixture(); let calls = 0, operations = 0, imageCount = 0;
  const http = await server((body, res) => {
    calls++; imageCount = Math.max(imageCount, (JSON.stringify(body).match(/image_url/g) || []).length);
    answer(res, calls > 22 ? "全部处理完成" : "", calls > 22 ? "stop" : "tool_calls", calls > 22 ? [] : Array.from({ length: calls === 1 ? 13 : 1 }, (_, n) => ({ id: `c${calls}-${n}`, name: "read", arguments: {} })));
  });
  const c = connection(http.url); f.store.put("aiConnection", c);
  const broker = { specs: [{ name: "read", description: "read", inputSchema: { type: "object", properties: {} } }], call: async () => { operations++; return { text: "完整资料", images: Array.from({ length: 7 }, (_, i) => `data:image/png;base64,${Buffer.from(String(i)).toString("base64")}`) }; } };
  const worker = new AIRuntime(f.config).worker(c, { requestId: "long" }, { connectionId: c.id, model: "fixture" }, broker);
  try {
    const thread = await worker.thread("fixture"), result = await worker.run(thread, "读完整", [], () => {}, signal());
    assert.equal(result.text, "全部处理完成"); assert.equal(calls, 23); assert.equal(operations, 34); assert.ok(imageCount >= 13 * 7);
  } finally { await worker.shutdown(); await http.close(); await f.close(); }
});

test("主动设置请求额度后保存工具结果，调整额度续接时不重复执行", async () => {
  const f = fixture(); let requests = 0, writes = 0;
  const http = await server((_body, res) => { requests++; answer(res, requests === 1 ? "" : "已完成", requests === 1 ? "tool_calls" : "stop", requests === 1 ? [{ id: "write-once", name: "save", arguments: {} }] : []); });
  const c = connection(http.url); f.store.put("aiConnection", c); f.config.saveModelPolicy(c.id, { model: "fixture", execution: { maxRequests: 1 } });
  const broker = { specs: [{ name: "save", description: "save", inputSchema: { type: "object", properties: {} } }], call: async () => { writes++; return { text: "已保存" }; } };
  const runtime = new AIRuntime(f.config), create = () => runtime.worker(c, { requestId: "pause" }, { connectionId: c.id, model: "fixture" }, broker);
  try {
    const first = create(); await assert.rejects(first.run(await first.thread("fixture"), "保存", [], () => {}, signal(), { requestId: "pause" }), AILimitReached); await first.shutdown();
    assert.equal(writes, 1); f.config.saveModelPolicy(c.id, { model: "fixture", execution: {} });
    const second = create(); assert.equal((await second.run(await second.thread("fixture"), "保存", [], () => {}, signal(), { requestId: "pause" })).text, "已完成"); await second.shutdown();
    assert.equal(writes, 1); assert.equal(requests, 2); assert.equal(f.store.get("nativeContinuation", "pause"), undefined);
  } finally { await http.close(); await f.close(); }
});

test("服务输出耗尽自动续写，用户指定输出额度则保留部分并暂停", async () => {
  let count = 0;
  const http = await server((_body, res) => answer(res, ++count === 1 ? "前半" : "后半", count === 1 ? "length" : "stop"));
  try {
    const req = { model: "fixture", system: "完整作答", messages: [{ role: "user" as const, text: "问题" }], signal: signal() };
    assert.equal((await invokeProvider(connection(http.url), "", req)).text, "前半后半");
    count = 0; await assert.rejects(invokeProvider(connection(http.url), "", { ...req, policy: { outputTokens: 20 } }), (error: any) => error instanceof AILimitReached && error.partialText === "前半");
  } finally { await http.close(); }
});

test("容量不足时分批整理末段与最后一张图，完整原文受任务权限保护", async () => {
  const f = fixture(), archive = new ContextArchive(f.store, "owner"); let original = "", seenTail = false, seenImage = false;
  const http = await server((body, res) => {
    const text = JSON.stringify(body.messages);
    if (text.length > 5000) { res.writeHead(400).end(JSON.stringify({ error: "maximum context length" })); return; }
    seenTail ||= text.includes("LAST_TEXT"); seenImage ||= text.includes("LAST_IMAGE");
    answer(res, body.messages[0]?.content.includes("整理继续任务") ? (text.includes("LAST_TEXT") ? "已读LAST_TEXT " : "已读片段 ") + (text.includes("LAST_IMAGE") ? "LAST_IMAGE" : "") : "综合完成");
  });
  try {
    const text = "资料".repeat(15000) + "LAST_TEXT";
    const result = await invokeProvider(connection(http.url), "", { model: "fixture", system: "完整处理", messages: [{ role: "user", text, images: ["data:image/png;base64,LAST_IMAGE"] }], archive: (system, messages) => original = archive.save(system, messages), signal: signal() });
    assert.equal(result.text, "综合完成"); assert.ok(seenTail && seenImage);
    assert.ok((await archive.call("read_saved_context", { id: original }, "", signal())).text.includes("LAST_TEXT"));
    await assert.rejects(new ContextArchive(f.store, "other").call("read_saved_context", { id: original }, "", signal()), /授权/);
  } finally { await http.close(); await f.close(); }
});

test("长工具结果可分页完整读取，轮询不会再次执行操作", async () => {
  const f = fixture(); let operations = 0, release!: () => void;
  const wait = new Promise<void>(resolve => release = resolve), text = "内容".repeat(600000) + "最后一段";
  const broker = new DeferredTools(f.store, "task", { specs: [{ name: "slow", description: "slow", inputSchema: {} }], call: async () => { operations++; await wait; return { text }; } }, signal);
  try {
    const receipt = JSON.parse((await broker.call("slow", {}, "once", signal())).text);
    release();
    const result = JSON.parse((await broker.call("read_tool_result", { id: receipt.id, offset: text.length - 4, length: 4 }, "poll", signal())).text);
    assert.equal(result.totalCharacters, text.length); assert.equal(result.text, "最后一段"); assert.equal(result.nextOffset, null);
    await broker.call("read_tool_result", { id: receipt.id }, "poll2", signal()); assert.equal(operations, 1);
  } finally { await f.close(); }
});

test("请求体超过旧 1MiB 时保持 UTF-8 内容，模型策略与目录分开保存", async () => {
  const text = "完整中文".repeat(300000) + "尾段", http = await server((body, res) => { res.end(JSON.stringify({ length: body.text.length, tail: body.text.slice(-2) })); });
  const f = fixture();
  try {
    const response = await fetch(http.url, { method: "POST", body: JSON.stringify({ text }) }); assert.deepEqual(await response.json(), { length: text.length, tail: "尾段" });
    const c = connection(http.url); f.store.put("aiConnection", c);
    f.config.saveModelPolicy(c.id, { model: "fixture", execution: { maxRetries: 0, maxConcurrent: 2 }, capacity: { contextTokens: 111111 } });
    await f.config.saveConnection(c.id, c);
    const model = (await f.config.models(c.id))[0]; assert.equal(model.execution?.maxRetries, 0); assert.equal(model.capacity?.contextTokens, 111111);
    f.config.saveApplicationPolicy({ maxConcurrent: null }); f.config.saveApplicationPolicy(f.config.applicationPolicy());
  } finally { await http.close(); await f.close(); }
});

test("默认并发不限；长导图标题、超过旧节点数和深层分支完整导出", async () => {
  const queue = new Scheduler(), releases = await Promise.all(Array.from({ length: 12 }, () => queue.acquire(signal(), true))); releases.forEach(release => release());
  const nodes = Array.from({ length: 1200 }, (_, i) => ({ id: String(i), text: i === 1199 ? "长标题".repeat(30) + "末尾保留" : `节点${i}`, parentId: i ? String(i - 1) : undefined }));
  validateMindMapNodes(nodes, "0");
  const positions = layoutMindMap(nodes, "0"), svg = createMindMapSvg({ rootId: "0", title: "导图", nodes, theme: "mono" } as MindMap, positions);
  assert.equal(positions.size, 1200); assert.ok(svg.replace(/<[^>]*>/g, "").includes("末尾保留")); assert.equal((svg.match(/<g>/g) || []).length, 1200);
});


test("输出中断后达到请求额度仍保留前段，未完成工具参数不会执行", async () => {
  let count = 0;
  const http = await server((_body, res) => answer(res, ++count === 1 ? "已完成前段" : "后段", count === 1 ? "length" : "stop"));
  try {
    const budget = new ExecutionBudget({ maxRequests: 1 });
    await assert.rejects(invokeProvider(connection(http.url), "", { model: "fixture", system: "", messages: [{ role: "user", text: "完整回答" }], onRequest: budget.request, signal: signal() }), (error: any) => error instanceof AILimitReached && error.partialText === "已完成前段");
    assert.equal(count, 1);
  } finally { await http.close(); }
  let parts = 0;
  const tools = await server((_body, res) => {
    if (++parts === 1) { res.writeHead(200, { "Content-Type": "text/event-stream" }); res.end('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"partial","function":{"name":"save","arguments":"{\\"text\\":"}}]},"finish_reason":"length"}]}\n\n'); }
    else answer(res, "", "tool_calls", [{ id: "complete", name: "save", arguments: { text: "完整内容" } }]);
  });
  try {
    const result = await invokeProvider(connection(tools.url), "", { model: "fixture", system: "", messages: [{ role: "user", text: "保存" }], signal: signal() });
    assert.equal(parts, 2); assert.deepEqual(result.toolCalls.map(c => c.id), ["complete"]); assert.equal(result.toolCalls[0].arguments.text, "完整内容");
  } finally { await tools.close(); }
});

test("总览多个阶段共享用户请求额度，调整后从未完成阶段继续", async () => {
  let requests = 0;
  const http = await server((_body, res) => { requests++; answer(res, "阶段已完成"); });
  const f = fixture(), c = connection(http.url); f.store.put("aiConnection", c);
  const first = new PersistentKnowledgeRuntime(f.store, f.config, new Scheduler()), second = new PersistentKnowledgeRuntime(f.store, f.config, new Scheduler());
  try {
    const budget = new ExecutionBudget({ maxRequests: 1 }); first.setExecutionBudget(budget); second.setExecutionBudget(budget);
    const session = createReadingSession(f.store, "course", [], { connectionId: c.id, model: "fixture" }, "阶段", 0);
    await first.read(session.id, { key: "one", prompt: "第一阶段" }, signal());
    await assert.rejects(second.read(session.id, { key: "two", prompt: "第二阶段" }, signal()), AILimitReached);
    assert.equal(requests, 1); second.setExecutionBudget(new ExecutionBudget());
    await second.read(session.id, { key: "two", prompt: "第二阶段" }, signal()); assert.equal(requests, 2);
  } finally { await first.close(); await second.close(); await f.close(); await http.close(); }
});
