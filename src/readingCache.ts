import type { Turn } from "../shared/types.ts";
import type { StudyView } from "../shared/study-notes.ts";

// Keep references to recent snapshots in this tab only. The live connection
// still supplies the authoritative snapshot on each new subscription.
export class RecentViews<T> {
  private entries = new Map<string, T>();
  constructor(private limit: number) {}
  get(key: string) {
    const entry = this.entries.get(key);
    if (entry !== undefined) this.set(key, entry);
    return entry;
  }
  set(key: string, value: T) {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
  }
  delete(key: string) {
    this.entries.delete(key);
  }
}
export const recentChats = new RecentViews<Turn[]>(6);
export const recentStudies = new RecentViews<StudyView>(12);
