import { differences } from "../shared/live-delta.ts";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import type { EventEmitter } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";

const requestSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("subscribe"), id: z.string().min(1), channel: z.string(), delta: z.boolean().optional() }),
  z.object({ type: z.literal("unsubscribe"), id: z.string().min(1) }),
]);
export interface LiveChannel { event: string; snapshot: () => unknown }

/** WebSockets leave the browser's HTTP connection slots available for pages and API calls. */
export function attachLiveEvents(server: Server, options: {
  origin: string;
  token: string;
  events: EventEmitter;
  resolve: (channel: string) => LiveChannel | undefined;
}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 0 });
  const alive = new WeakSet<WebSocket>();
  const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (req.url !== "/api/live" || req.headers.host !== new URL(options.origin).host ||
      req.headers.origin !== options.origin || req.headers["sec-fetch-site"] === "cross-site" ||
      !req.headers.cookie?.split(";").some(c => c.trim() === `lecture_session=${options.token}`)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws));
  };
  server.on("upgrade", upgrade);
  wss.on("connection", socket => {
    const subscriptions = new Map<string, { event: string; send: () => void }>();
    alive.add(socket);
    socket.on("pong", () => alive.add(socket));
    socket.on("error", () => socket.terminate());
    const send = (value: unknown) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      // A suspended tab catches up from a fresh snapshot instead of retaining an unbounded queue.
      if (socket.bufferedAmount > 8 * 1024 * 1024) { socket.terminate(); return; }
      socket.send(JSON.stringify(value));
    };
    const unsubscribe = (id: string) => {
      const previous = subscriptions.get(id);
      if (previous) options.events.off(previous.event, previous.send);
      subscriptions.delete(id);
    };
    socket.on("message", (raw, binary) => {
      let request: z.infer<typeof requestSchema>;
      try { request = requestSchema.parse(binary ? undefined : JSON.parse(raw.toString())); }
      catch { socket.close(1008, "Invalid subscription"); return; }
      unsubscribe(request.id);
      if (request.type === "unsubscribe") return;
      try {
        if (subscriptions.size >= 32) throw Error("Too many subscriptions");
        const channel = options.resolve(request.channel);
        if (!channel) throw Error("Unknown channel");
        let previous: any, sequence = 0;
        const publish = () => {
          try {
            const data = channel.snapshot();
            if (!request.delta || sequence === 0) send({ id: request.id, data, ...(request.delta ? {sequence: ++sequence} : {}) });
            else { const changes = differences(previous, data); if (!changes.length) return; send({ id: request.id, changes, sequence: ++sequence }); }
            if (request.delta) previous = structuredClone(data);
          }
          catch { send({ id: request.id, error: "无法读取更新，请重新打开对应内容" }); }
        };
        subscriptions.set(request.id, { event: channel.event, send: publish });
        options.events.on(channel.event, publish);
        publish();
      } catch { send({ id: request.id, error: "无法读取更新，请重新打开对应内容" }); }
    });
    socket.on("close", () => { for (const id of subscriptions.keys()) unsubscribe(id); });
  });
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (!alive.has(socket)) { socket.terminate(); continue; }
      alive.delete(socket);
      socket.ping();
    }
  }, 30000);
  heartbeat.unref();
  return {
    close() {
      clearInterval(heartbeat);
      server.off("upgrade", upgrade);
      for (const socket of wss.clients) socket.terminate();
      wss.close();
    },
  };
}
