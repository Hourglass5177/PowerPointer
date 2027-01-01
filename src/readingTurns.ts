import type { Turn } from "../shared/types.ts";
import { sourceMap } from "../shared/chat.ts";

export type OutgoingQuestion = { question: string; requestId: string; error?: string };
type WindowState = { turns: Turn[]; sources: ReturnType<typeof sourceMap>; outgoing?: OutgoingQuestion };
const empty: WindowState = { turns: [], sources: sourceMap([]) };

/** Live deltas preserve references to unchanged turns and source lists. */
export class ReadingTurns {
  private windows = new Map<string, WindowState>();
  private listeners = new Set<() => void>();

  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };

  get(id: string) {
    return this.windows.get(id) ?? empty;
  }

  stage(id: string, outgoing: OutgoingQuestion) {
    const current = this.get(id);
    if (current.outgoing && !current.outgoing.error) return false;
    this.windows.set(id, { ...current, outgoing });
    this.listeners.forEach(notify => notify());
    return true;
  }

  fail(id: string, requestId: string, error: string) {
    const current = this.get(id);
    // The websocket may have confirmed this request even if its HTTP response was lost.
    if (current.outgoing?.requestId !== requestId) return;
    this.windows.set(id, { ...current, outgoing: { ...current.outgoing, error } });
    this.listeners.forEach(notify => notify());
  }

  private publish(id: string, turns: Turn[]) {
    const previous = this.get(id);
    const sameSources = turns.length === previous.turns.length && turns.every((t, i) =>
      t.snapshot.sources === previous.turns[i].snapshot.sources && t.toolSources === previous.turns[i].toolSources);
    const pending = previous.outgoing;
    const outgoing = pending && !turns.some(t => t.requestId === pending.requestId) ? pending : undefined;
    this.windows.set(id, { turns, sources: sameSources ? previous.sources : sourceMap(turns), outgoing });
  }

  replace(turns: Turn[], closed: Set<string>) {
    const grouped = new Map<string, Turn[]>();
    for (const turn of turns) {
      const id = turn.readingSessionId;
      if (!id || closed.has(id)) continue;
      if (!grouped.has(id)) grouped.set(id, []);
      grouped.get(id)!.push(turn);
    }
    for (const [id, current] of this.windows) {
      if (grouped.has(id)) continue;
      if (!current.outgoing || closed.has(id)) this.windows.delete(id);
      else if (current.turns.length) this.publish(id, []);
    }
    for (const [id, rows] of grouped) {
      const previous = this.get(id).turns;
      if (rows.length !== previous.length || rows.some((t, i) => t !== previous[i])) this.publish(id, rows);
    }
    this.listeners.forEach(notify => notify());
  }

  add(id: string, turn: Turn) {
    const previous = this.get(id).turns;
    // The live stream can already be ahead of the POST response.
    if (previous.some(t => t.id === turn.id)) return;
    this.publish(id, [...previous, turn]);
    this.listeners.forEach(notify => notify());
  }

  forget(id: string) {
    if (this.windows.delete(id)) this.listeners.forEach(notify => notify());
  }
}
