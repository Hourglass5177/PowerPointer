import type { ReadingSession } from "../shared/types.ts";

type Fields = Pick<ReadingSession, "layout" | "settings">;
type Edit<K extends keyof Fields = keyof Fields> = { value: Fields[K]; revision?: number };
type Edits = { [K in keyof Fields]?: Edit<K> };

/** Hold local intent until the live snapshot includes the corresponding save. */
export class ReadingEdits {
  private pending = new Map<string, Edits>();

  begin(id: string, changes: Partial<Fields>) {
    const edits: Edits = {};
    if (changes.layout) edits.layout = {value: changes.layout};
    if (changes.settings) edits.settings = {value: changes.settings};
    if (Object.keys(edits).length) this.pending.set(id, {...this.pending.get(id), ...edits});
    return edits;
  }

  acknowledge(edits: Edits, revision: number | undefined) {
    // Each request owns its tokens; acknowledging an older save cannot clear a
    // newer edit, even when the user moves A -> B -> A before either save ends.
    for (const edit of Object.values(edits)) edit.revision = revision;
  }

  merge(session: ReadingSession): ReadingSession {
    const pending = this.pending.get(session.id);
    if (!pending) return session;
    const overrides: Partial<Fields> = {};
    for (const key of ["layout", "settings"] as const) {
      const edit = pending[key];
      if (!edit) continue;
      if (edit.revision !== undefined && (session.revision ?? 0) >= edit.revision) delete pending[key];
      else Object.assign(overrides, {[key]: edit.value});
    }
    if (!Object.keys(pending).length) this.pending.delete(session.id);
    return Object.keys(overrides).length ? {...session, ...overrides} : session;
  }

  forget(id: string) { this.pending.delete(id); }
}
