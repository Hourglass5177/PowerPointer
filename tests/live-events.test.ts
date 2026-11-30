import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Agent, createServer, get } from "node:http";
import { EventEmitter, once } from "node:events";
import { WebSocket } from "ws";
import { attachLiveEvents } from "../server/live-events.ts";
import { LiveConnection } from "../src/liveEvents.ts";

async function fixture(t: TestContext) {
  const server = createServer((_req, res) => res.end("page loaded"));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const events = new EventEmitter();
  let version = 0;
  const live = attachLiveEvents(server, {
    origin, token: "test-session", events,
    resolve: channel => ["reading", "chat-a", "chat-b"].includes(channel)
      ? { event: channel, snapshot: () => ({ channel, version }) } : undefined,
  });
  const agent = new Agent({ keepAlive: true, maxSockets: 6 });
  const sockets: WebSocket[] = [];
  const connect = (headers = { Origin: origin, Cookie: "lecture_session=test-session" }) => {
    const socket = new WebSocket(origin.replace("http:", "ws:") + "/api/live", { agent, headers });
    sockets.push(socket); return socket;
  };
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    live.close(); agent.destroy(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  return { origin, events, agent, connect, update: () => ++version };
}
async function subscribe(socket: WebSocket, id: string, channel: string) {
  const message = once(socket, "message");
  socket.send(JSON.stringify({ type: "subscribe", id, channel }));
  return JSON.parse(String((await message)[0]));
}

test("八个页面同时订阅，六连接额度下普通页面请求仍完成，关闭页面不影响其他订阅", { timeout: 10000 }, async t => {
  const f = await fixture(t);
  const sockets = await Promise.all(Array.from({ length: 8 }, async () => {
    const socket = f.connect(); await once(socket, "open");
    assert.deepEqual(await subscribe(socket, "1", "reading"), { id: "1", data: { channel: "reading", version: 0 } });
    return socket;
  }));
  assert.equal(f.events.listenerCount("reading"), 8);
  const body = await new Promise<string>((resolve, reject) => {
    const request = get(f.origin + "/page", { agent: f.agent, timeout: 1000 }, res => {
      let data = ""; res.on("data", chunk => data += chunk); res.on("end", () => resolve(data));
    }).on("error", reject);
    request.on("timeout", () => request.destroy(Error("HTTP request stalled")));
  });
  assert.equal(body, "page loaded");
  const closed = once(sockets[0], "close"), removed = once(f.events, "removeListener");
  sockets[0].close(); await Promise.all([closed, removed]);
  const updates = sockets.slice(1).map(socket => once(socket, "message"));
  f.update(); f.events.emit("reading");
  for (const message of await Promise.all(updates)) assert.equal(JSON.parse(String(message[0])).data.version, 1);
  assert.equal(f.events.listenerCount("reading"), 7);
});

test("订阅按页面和会话隔离，切换时解除旧订阅，重新连接收到最新快照", { timeout: 5000 }, async t => {
  const f = await fixture(t);
  const socket = f.connect(); await once(socket, "open");
  await subscribe(socket, "reading", "reading");
  await subscribe(socket, "chat", "chat-a");
  assert.deepEqual(await subscribe(socket, "chat", "chat-b"), { id: "chat", data: { channel: "chat-b", version: 0 } });
  assert.equal(f.events.listenerCount("chat-a"), 0);
  const update = once(socket, "message"); f.update(); f.events.emit("chat-b");
  assert.deepEqual(JSON.parse(String((await update)[0])), { id: "chat", data: { channel: "chat-b", version: 1 } });
  socket.send(JSON.stringify({ type: "unsubscribe", id: "chat" }));
  // The subsequent snapshot confirms the unsubscribe was processed in wire order.
  await subscribe(socket, "reading", "reading");
  assert.equal(f.events.listenerCount("chat-b"), 0);
  const closed = once(socket, "close"), removed = once(f.events, "removeListener");
  socket.close(); await Promise.all([closed, removed]);
  assert.equal(f.events.listenerCount("reading"), 0);
  const next = f.connect(); await once(next, "open");
  assert.equal((await subscribe(next, "chat", "chat-b")).data.version, 1);
  assert.ok((await subscribe(next, "unknown", "other")).error);
});

test("实时连接沿用本地来源与会话校验", { timeout: 5000 }, async t => {
  const f = await fixture(t);
  for (const headers of [
    { Origin: "https://untrusted.example", Cookie: "lecture_session=test-session" },
    { Origin: f.origin, Cookie: "lecture_session=expired" },
    { Origin: "", Cookie: "lecture_session=test-session" },
  ]) {
    const socket = f.connect(headers);
    socket.on("error", () => {});
    const status = await new Promise<number>(resolve => socket.once("unexpected-response", (_req, response) => { response.resume(); resolve(response.statusCode!); }));
    assert.equal(status, 403); socket.terminate();
  }
});

class FakeSocket {
  readyState = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;
  onclose?: () => void;
  sent: any[] = [];
  send(value: string) { this.sent.push(JSON.parse(value)); }
  open() { this.readyState = 1; this.onopen?.(); }
  message(id: string, data: unknown) { this.onmessage?.({ data: JSON.stringify({ id, data }) }); }
  close() { this.readyState = 3; this.onclose?.(); }
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

test("页面内多个功能共用连接，取消一个订阅不会关闭其他功能，旧消息不串到新会话", async () => {
  const sockets: FakeSocket[] = [];
  const connection = new LiveConnection(() => { const socket = new FakeSocket(); sockets.push(socket); return socket as unknown as globalThis.WebSocket; }, async () => {});
  const received: string[] = [];
  const offReading = connection.subscribe("reading", { message: data => received.push(`reading:${data}`) });
  const offA = connection.subscribe("chat-a", { message: data => received.push(`a:${data}`) });
  await flush(); assert.equal(sockets.length, 1);
  const socket = sockets[0]; socket.open();
  const [reading, a] = socket.sent;
  socket.message(reading.id, "initial"); socket.message(a.id, "initial");
  offA(); assert.equal(socket.readyState, 1);
  const offB = connection.subscribe("chat-b", { message: data => received.push(`b:${data}`) });
  const b = socket.sent.at(-1);
  socket.message(a.id, "late"); socket.message(b.id, "current");
  assert.deepEqual(received, ["reading:initial", "a:initial", "b:current"]);
  offReading(); assert.equal(socket.readyState, 1);
  offB(); assert.equal(socket.readyState, 3);
});

test("断线后只重建一条连接，刷新会话并恢复全部订阅，组件卸载后停止重试", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sockets: FakeSocket[] = [], received: unknown[] = [];
  let refreshes = 0, errors = 0;
  const connection = new LiveConnection(() => { const socket = new FakeSocket(); sockets.push(socket); return socket as unknown as globalThis.WebSocket; }, async () => { refreshes++; });
  const offA = connection.subscribe("chat-a", { message: data => received.push(data), error: () => errors++ });
  const offReading = connection.subscribe("reading", { message: data => received.push(data), error: () => errors++ });
  await flush(); sockets[0].open(); sockets[0].close();
  assert.equal(errors, 2);
  t.mock.timers.tick(2000); await flush();
  assert.equal(refreshes, 2); assert.equal(sockets.length, 2);
  sockets[1].open(); assert.equal(sockets[1].sent.length, 2);
  sockets[0].message(sockets[0].sent[0].id, "stale");
  sockets[1].message(sockets[1].sent[0].id, "restored");
  assert.deepEqual(received, ["restored"]);
  sockets[1].close(); offA(); offReading();
  t.mock.timers.tick(2000); await flush(); assert.equal(sockets.length, 2);
});

test("连接准备期间关闭页面或更换订阅，不会留下孤立连接", async () => {
  let resolveFirst!: () => void;
  const first = new Promise<void>(resolve => { resolveFirst = resolve; });
  const sockets: FakeSocket[] = [];
  let refreshes = 0;
  const connection = new LiveConnection(() => { const socket = new FakeSocket(); sockets.push(socket); return socket as unknown as globalThis.WebSocket; }, () => ++refreshes === 1 ? first : Promise.resolve());
  const offA = connection.subscribe("chat-a", { message: () => {} }); offA();
  const offB = connection.subscribe("chat-b", { message: () => {} });
  await flush(); resolveFirst(); await flush();
  assert.equal(sockets.length, 1); sockets[0].open();
  assert.deepEqual(sockets[0].sent.map(s => s.channel), ["chat-b"]); offB();
});
