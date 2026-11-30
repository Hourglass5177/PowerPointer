import { applyChanges, type Change } from "../shared/live-delta.ts";
import { bootstrap } from "./api.ts";

export interface LiveListener {
  open?: () => void;
  message: (data: any) => void;
  error?: () => void;
}

/** One connection per page, shared by chat, reading, AI settings and research. */
export class LiveConnection {
  private listeners = new Map<string, { channel: string; listener: LiveListener }>();
  private snapshots = new Map<string, { sequence: number; data: any }>();
  private sequence = 0;
  private generation = 0;
  private socket?: WebSocket;
  private connecting = false;
  private retry?: ReturnType<typeof setTimeout>;
  constructor(private createSocket: () => WebSocket, private refreshSession: () => Promise<void>, private retryMs = 2000) {}

  subscribe(channel: string, listener: LiveListener) {
    const id = String(++this.sequence);
    this.listeners.set(id, { channel, listener });
    if (this.socket?.readyState === 1) {
      const socket = this.socket;
      socket.send(JSON.stringify({ type: "subscribe", id, channel, delta: true }));
      queueMicrotask(() => { if (this.socket === socket && socket.readyState === 1 && this.listeners.has(id)) listener.open?.(); });
    } else if (!this.retry) void this.connect();
    return () => {
      this.snapshots.delete(id);
      if (!this.listeners.delete(id)) return;
      if (this.socket?.readyState === 1) this.socket.send(JSON.stringify({ type: "unsubscribe", id }));
      if (!this.listeners.size) {
        this.generation++;
        this.connecting = false;
        clearTimeout(this.retry); this.retry = undefined;
        const socket = this.socket; this.socket = undefined;
        socket?.close();
      }
    };
  }

  private failed() {
    for (const { listener } of [...this.listeners.values()]) listener.error?.();
    if (!this.listeners.size || this.retry) return;
    this.retry = setTimeout(() => { this.retry = undefined; void this.connect(); }, this.retryMs);
  }

  private async connect() {
    if (this.connecting || this.socket || !this.listeners.size) return;
    const generation = this.generation;
    this.connecting = true;
    try {
      // Refresh the session cookie as well, so restarting the local service recovers every tab.
      await this.refreshSession();
      if (generation !== this.generation || !this.listeners.size) return;
      const socket = this.createSocket();
      this.socket = socket;
      socket.onopen = () => {
        if (this.socket !== socket) return;
        this.snapshots.clear();
        for (const [id, { channel, listener }] of this.listeners) {
          socket.send(JSON.stringify({ type: "subscribe", id, channel, delta: true }));
          listener.open?.();
        }
      };
      socket.onmessage = event => {
        if (this.socket !== socket) return;
        let value: { id: string; data?: unknown; error?: string; sequence?: number; changes?: Change[] };
        try { value = JSON.parse(event.data); } catch { return; }
        const subscription = value && this.listeners.get(value.id);
        if (!subscription) return;
        if (value.error) subscription.listener.error?.();
        else {
          if (value.changes) {
            const previous = this.snapshots.get(value.id);
            if (!previous || value.sequence !== previous.sequence + 1) { this.snapshots.delete(value.id); socket.send(JSON.stringify({type:"subscribe",id:value.id,channel:subscription.channel,delta:true})); return; }
            value.data = applyChanges(previous.data, value.changes);
          }
          this.snapshots.set(value.id, {sequence: value.sequence || 0, data:value.data});
          subscription.listener.message(value.data);
        }
      };
      socket.onerror = () => socket.close();
      socket.onclose = () => {
        if (this.socket !== socket) return;
        this.socket = undefined;
        this.failed();
      };
    } catch { if (generation === this.generation) this.failed(); }
    finally { if (generation === this.generation) this.connecting = false; }
  }
}

let connection: LiveConnection | undefined;
export function subscribeLive(channel: string, listener: LiveListener) {
  connection ||= new LiveConnection(() => {
    const url = new URL("/api/live", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    return new WebSocket(url);
  }, bootstrap);
  return connection.subscribe(channel, listener);
}
