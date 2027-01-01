import { randomUUID } from "node:crypto";
import type { AISettings, Course, LearningNote } from "../shared/types.ts";
import {
  clipPattern,
  clipToken,
  mergeStudy,
  studyKey,
  type StudyContent,
  type StudyOrigin,
  type StudyScope,
  type StudyPart,
  type StudyClip,
  type StudyVersion,
  type StudyView,
  type StudyArchive,
} from "../shared/study-notes.ts";
import type { Store } from "./store.ts";

export interface StudyBook extends StudyScope {
  examUse?: StudyView["examUse"];
  snapshot?: string;
  archives?: StudyArchive[];
  useExams?: boolean;
  origin?: StudyOrigin;
  id: string;
  sections: Record<string, string>;
  settings: AISettings;
  request: string;
  missing: number[];
  elapsed: number;
  tokens?: number;
}
interface Snapshot extends StudyVersion {
  bookId: string;
  previous?: string;
  missing?: number[];
}
interface Revision {
  id: string;
  previous?: string;
  part: StudyPart;
  // A hand edit shares its generator baseline with the preceding edits.
  baselineId?: string;
  original?: StudyContent;
}
type Draft = Pick<StudyContent, "title" | "text">;
export function changed(): never {
  throw Object.assign(Error("笔记已有新版本。请对照最新正文后再保存，草稿已保留。"), { status: 409 });
}
export function requireScope(store: Store, scope: StudyScope) {
  const doc = store.document(scope.documentId);
  if (!doc || (scope.courseId && !store.get<Course>("course", scope.courseId)?.documentIds.includes(doc.id)))
    throw Error("当前课件已移除");
  return doc;
}
const different = (a: Draft, b: Draft) => a.title !== b.title || a.text !== b.text;

export class StudyBooks {
  constructor(readonly store: Store) {}
  find(id: string) {
    return this.store.get<StudyBook>("studyBook", id);
  }
  private get(version: string) {
    const record = this.store.get<Revision>("studyRevision", version);
    if (!record) throw Error("找不到笔记版本");
    return record;
  }
  private current(book: StudyBook, id: string, version?: string) {
    const latest = book.sections[id];
    if (!latest || (version && version !== latest)) return changed();
    return this.get(latest);
  }
  isPersonalEdit(book: StudyBook, id: string, base: string) {
    let revision = this.current(book, id);
    while (revision.id !== base) {
      if (!revision.part.edited || !revision.previous || revision.original) return false;
      revision = this.get(revision.previous);
    }
    return true;
  }
  parts(book: StudyBook) {
    return Object.values(book.sections)
      .map((v) => this.get(v).part)
      .sort((a, b) => a.pages[0] - b.pages[0]);
  }
  history(book: StudyBook, id: string) {
    let r = this.current(book, id);
    const result = [r.part];
    while (r.previous) {
      r = this.get(r.previous);
      result.push(r.part);
    }
    return result;
  }
  // Snapshots reference immutable section revisions. Opening the timeline never
  // loads the Markdown, attachments or earlier versions of unchanged sections.
  record(book: StudyBook, label: string, changed: string[], savedAt = Date.now()) {
    const id = randomUUID();
    this.store.put<Snapshot>("studySnapshot", {
      id,
      bookId: book.id,
      previous: book.snapshot,
      sections: book.sections,
      changed,
      savedAt,
      label,
      request: book.request,
      missing: book.missing,
    });
    book.snapshot = id;
  }
  ensureHistory(book: StudyBook) {
    if (!book.snapshot && Object.keys(book.sections).length)
      this.record(
        book,
        "原有笔记",
        Object.keys(book.sections),
        Math.max(...this.parts(book).map((p) => p.savedAt)),
      );
  }
  private snapshot(book: StudyBook, id: string) {
    const item = this.store.get<Snapshot>("studySnapshot", id);
    if (!item || item.bookId !== book.id) throw Error("找不到这份笔记的历史版本");
    return item;
  }
  versions(book: StudyBook) {
    const versions: StudyVersion[] = [];
    for (let id = book.snapshot; id; ) {
      const item = this.snapshot(book, id);
      versions.push(item);
      id = item.previous;
    }
    return versions;
  }
  preview(book: StudyBook, id: string) {
    return this.parts({ ...book, sections: this.snapshot(book, id).sections });
  }
  restoreBook(scope: StudyScope, expected: string, id: string) {
    this.store.transaction(() => {
      requireScope(this.store, scope);
      const book = this.find(studyKey(scope));
      if (!book || book.snapshot !== expected || id === expected) return changed();
      if (this.store.get("studyJob", book.id)) throw Error("请先处理当前更新，或将待采纳稿存入历史");
      const item = this.snapshot(book, id);
      const ids = [...new Set([...Object.keys(book.sections), ...Object.keys(item.sections)])].filter(
        (key) => book.sections[key] !== item.sections[key],
      );
      if (!ids.length) return;
      for (const key of ids) {
        if (!item.sections[key]) {
          delete book.sections[key];
          continue;
        }
        const { part, original, baselineId } = this.get(item.sections[key]);
        if (part.id !== key) return changed();
        this.put(book, key, { title: part.title, text: part.text, pages: part.pages }, part.clips, {
          original,
          baselineId,
        });
      }
      book.missing = item.missing ?? book.missing;
      book.request = item.request ?? book.request;
      this.record(book, "恢复整篇", ids);
      this.store.put("studyBook", book);
    });
  }
  private put(
    book: StudyBook,
    id: string,
    data: StudyContent,
    clips: StudyClip[],
    base?: Pick<Revision, "baselineId" | "original">,
  ) {
    const version = randomUUID();
    const part: StudyPart = {
      ...data,
      id,
      clips,
      version,
      savedAt: Date.now(),
      edited: !!(base?.baselineId || base?.original),
    };
    this.store.put<Revision>("studyRevision", { id: version, part, previous: book.sections[id], ...base });
    book.sections[id] = version;
    return part;
  }
  append(book: StudyBook, data: StudyContent) {
    return this.put(book, randomUUID(), data, []);
  }
  private clips(book: StudyBook, part: StudyPart, text: string) {
    const ids = [...new Set([...text.matchAll(clipPattern)].map((m) => m[1]))];
    return ids.map((id) => {
      const existing = part.clips.find((c) => c.id === id);
      if (existing) return existing;
      const note = this.store.get<LearningNote>("note", id);
      if (
        !note ||
        note.deletedAt ||
        note.courseId !== book.courseId ||
        (!book.courseId && note.documentId !== book.documentId)
      )
        throw Error("摘录已移除或不属于当前课程，请重新选择。");
      const { title, text, sources, anchor } = note;
      if (anchor?.image) this.store.put("studyAttachment", { id: anchor.image });
      return { id, title, text, sources, ...(anchor ? { anchor } : {}) };
    });
  }
  edit(scope: StudyScope, id: string, version: string, edit: Draft | { restore: string }) {
    return this.store.transaction(() => {
      requireScope(this.store, scope);
      const book = this.find(studyKey(scope));
      if (!book) throw Error("主笔记不存在");
      const current = this.current(book, id, version);
      if (!("restore" in edit) && !different(edit, current.part)) return current.part;
      this.ensureHistory(book);
      let next: StudyPart;
      if ("restore" in edit) {
        const old = this.history(book, id).find((r) => r.version === edit.restore);
        if (!old) throw Error("版本不属于当前小节");
        const { baselineId, original } = this.get(old.version);
        next = this.put(book, id, { title: old.title, text: old.text, pages: old.pages }, old.clips, {
          baselineId,
          original,
        });
      } else {
        const baselineId = current.baselineId || current.id;
        const base = this.get(baselineId);
        const modified = different(edit, base.original || base.part);
        next = this.put(
          book,
          id,
          { title: edit.title, text: edit.text, pages: current.part.pages },
          this.clips(book, current.part, edit.text),
          modified ? { baselineId } : undefined,
        );
      }
      this.record(book, "restore" in edit ? "恢复单节" : "手动编辑", [id]);
      this.store.put("studyBook", book);
      return next;
    });
  }
  compare(book: StudyBook, id: string, suggested: StudyContent) {
    const current = this.current(book, id);
    if (!current.part.edited) return { id, version: current.id, suggested, merged: suggested, conflict: false };
    const baseline = current.baselineId ? this.get(current.baselineId) : current;
    const { merged, conflict } = mergeStudy(baseline.original || baseline.part, current.part, suggested);
    return { id, version: current.id, suggested, merged, conflict };
  }
  adopt(book: StudyBook, id: string, version: string, suggested: StudyContent, choice: "merge" | "replace") {
    const { part } = this.current(book, id, version);
    const { merged } = this.compare(book, id, suggested);
    const data = choice === "merge" ? merged : { ...suggested };
    // A complete replacement is explicit. Even then the user's embedded notes survive.
    for (const clip of part.clips)
      if (!data.text.includes(clipToken(clip.id))) data.text += "\n\n" + clipToken(clip.id);
    this.put(book, id, data, part.clips, different(data, suggested) ? { original: suggested } : undefined);
  }
}
