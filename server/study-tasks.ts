import { randomUUID } from "node:crypto";
import type { AISettings } from "../shared/types.ts";
import {
  studyKey,
  pageRanges,
  type StudyContent,
  type StudyScope,
  type StudyView,
  type StudyProgress,
  type StudyLive,
} from "../shared/study-notes.ts";
import type { Store } from "./store.ts";
import { materialIndex, type IndexedPage } from "./material-index.ts";
import {
  joinStudy,
  parseStudy,
  splitStudyBatch,
  studyBatches,
  studyIndex,
  studyPrompt,
  type StudyBatch,
} from "./study-content.ts";
import { changed, requireScope, StudyBooks, type StudyBook } from "./study-books.ts";
import { retryAI } from "./ai-retry.ts";
import { studyContext, studySource, type StudyAnchor } from "./study-context.ts";
import { StudySession } from "./study-session.ts";

export type StudyOptions = {
  settings: AISettings;
  request: string;
  sections: string[];
  supplement?: boolean;
  conversationId?: string;
  independent?: boolean;
};
interface Job extends StudyOptions {
  planned?: boolean;
  anchor?: StudyAnchor;
  id: string;
  scope: StudyScope;
  progress: StudyProgress;
  batches: StudyBatch[];
  pages: number[];
  pending?: boolean;
}
export type StudyInput = {
  session: StudySession;
  batch: StudyBatch;
  texts: Map<number, string>;
  prompt: (materials: string) => string;
};
type Runner = (input: {
  study?: StudyInput;
  prompt: string;
  documentId: string;
  images: number[];
  settings: AISettings;
  signal: AbortSignal;
  requestId: string;
  activity: (label: string) => void;
  update: (details: Partial<StudyLive> & { text?: string }) => void;
  usage: (total: number) => void;
}) => Promise<{ text: string; unread?: number[] }>;
export type PickChange = { id: string; version: string; choice: "merge" | "replace" };
const unique = (pages: number[]) => [...new Set(pages)].sort((a, b) => a - b);
const issue = (e: unknown) => (e instanceof Error ? e.message : String(e));
const elapsed = (p: StudyProgress) => p.elapsed + (p.started ? Date.now() - p.started : 0);

export class StudyTasks {
  readonly books: StudyBooks;
  private running = new Map<string, { job: Job; controller: AbortController; live?: StudyLive }>();
  private closed = false;
  constructor(
    private store: Store,
    private notify: (id: string) => void,
    private generate: Runner,
    private resolve: (settings: AISettings) => Promise<AISettings>,
    private index = materialIndex,
  ) {
    this.books = new StudyBooks(store);
    for (const j of store.all<Job>("studyJob"))
      if (j.progress.state === "working") {
        j.progress.state = "paused";
        j.progress.started = undefined;
        j.progress.message = j.pending
          ? "上次请求的结果尚未确认。继续时会重试这一批，可能产生额外用量。"
          : "已保存进度，可继续整理";
        store.put("studyJob", j);
      }
  }
  private job(key: string) {
    return this.running.get(key)?.job || this.store.get<Job>("studyJob", key);
  }
  private publish(j: Job, save = true) {
    if (this.closed || this.job(j.id)?.progress.id !== j.progress.id) return;
    if (save) {
      if (j.progress.started) {
        j.progress.elapsed = elapsed(j.progress);
        j.progress.started = Date.now();
      }
      this.store.put("studyJob", j);
    }
    this.notify(j.id);
  }
  private contents(j: Job) {
    return joinStudy(j.batches.flatMap((b) => b.result || []));
  }
  private proposals(j: Job, book: StudyBook) {
    return j.sections.flatMap((id) => {
      const [draft] = joinStudy(
        j.batches.filter((b) => b.section === id).flatMap((b) => b.result || []),
        true,
      );
      return draft ? [this.books.compare(book, id, draft)] : [];
    });
  }
  view(scope: StudyScope): StudyView {
    const id = studyKey(scope),
      book = this.books.find(id),
      job = this.job(id);
    return {
      parts: book ? this.books.parts(book) : [],
      missing: book?.missing || [],
      request: job?.request ?? book?.request,
      origin: book?.origin,
      settings: job?.settings || book?.settings,
      tokens: book?.tokens,
      elapsed: book?.elapsed,
      progress: job && { ...job.progress, live: this.running.get(id)?.live },
      proposals: book && job?.progress.state === "review" ? this.proposals(job, book) : [],
      preview: job && !job.sections.length ? this.contents(job) : [],
    };
  }
  start(scope: StudyScope, input: StudyOptions) {
    const key = studyKey(scope),
      doc = requireScope(this.store, scope),
      book = this.books.find(key);
    if (this.job(key)) throw Error("已有整理任务，请继续或处理当前稿件");
    const sections = [...new Set(input.sections)];
    if (
      sections.some((id) => !book?.sections[id]) ||
      (input.supplement && (!book?.missing.length || sections.length)) ||
      (book && !sections.length && !input.supplement)
    )
      return changed();
    const pages = input.supplement
      ? book!.missing
      : sections.length
        ? unique(
            this.books
              .parts(book!)
              .filter((p) => sections.includes(p.id))
              .flatMap((p) => p.pages),
          )
        : Array.from({ length: doc.pages }, (_, i) => i + 1);
    const progress: StudyProgress = {
      id: randomUUID(),
      state: "working",
      message: "准备课件",
      elapsed: 0,
      completed: 0,
      total: pages.length,
      sections: 0,
      missing: [],
      updating: !!book,
    };
    const { conversationId, independent, ...options } = input;
    const anchor = independent ? undefined : studySource(this.store, scope, conversationId);
    this.launch({ id: key, scope, ...options, anchor, sections, pages, progress, batches: [] });
  }
  private launch(j: Job) {
    const controller = new AbortController();
    j.progress.state = "working";
    j.progress.started = Date.now();
    j.progress.message = "准备课件";
    this.running.set(j.id, { controller, job: j });
    this.publish(j);
    void this.run(j, controller.signal)
      .catch((error) => {
        if (this.closed || this.running.get(j.id)?.job !== j) return;
        j.progress.state = controller.signal.aborted ? "paused" : "failed";
        j.progress.message = controller.signal.aborted ? "整理已停止，已完成的部分可以继续阅读" : issue(error);
        if (j.pending) j.progress.message += "。本批结果未确认，重试可能产生额外用量。";
      })
      .finally(() => {
        if (this.closed || this.running.get(j.id)?.job !== j) return;
        this.running.delete(j.id);
        j.progress.elapsed = elapsed(j.progress);
        j.progress.started = undefined;
        if (this.store.get<Job>("studyJob", j.id)) this.publish(j);
        else this.notify(j.id);
      });
  }
  private count(j: Job) {
    if (!j.batches.length) {
      j.progress.completed = 0;
      return;
    }
    const waiting = new Set(j.batches.filter((b) => !b.result).flatMap((b) => b.slices.map((s) => s.page)));
    const missing = unique(j.batches.flatMap((b) => b.missing || []));
    j.progress.missing = missing;
    for (const p of missing) waiting.add(p);
    j.progress.completed = j.pages.filter((p) => !waiting.has(p)).length;
    j.progress.sections = j.sections.length
      ? j.sections.filter((id) => j.batches.filter((b) => b.section === id).every((b) => b.result)).length
      : this.contents(j).length;
  }
  private async run(j: Job, signal: AbortSignal) {
    const show = (message: string) => {
      if (signal.aborted || message === j.progress.message) return;
      j.progress.message = message;
      this.publish(j, false);
    };
    const { documentId } = j.scope,
      doc = requireScope(this.store, j.scope);
    const settings = await this.resolve(j.settings);
    signal.throwIfAborted();
    j.settings = settings;
    const texts = new Map(
      this.store.pages(documentId).map((p) => [p.page, p.text.replace(/\r\n/g, "\n").trim()]),
    );
    if (texts.size < doc.pages) throw Error("课件文字仍在提取，请稍后继续");
    const index = await this.index(this.store, documentId, signal, (page) => {
      if (page === 1 || page % 5 === 0 || page === doc.pages)
        show("检查图表 · " + page + "/" + doc.pages + " 页");
    });
    signal.throwIfAborted();
    const context = j.anchor && studyContext(this.store, j.scope, j.anchor, settings, texts);
    const adaptive = !!context && !!settings.agentTools && !settings.textOnly && !j.supplement;
    const details = new Map(studyIndex(index.pages, texts, adaptive).map((p) => [p.page, p]));
    if (j.pages.some((p) => !details.has(p))) throw Error("课件索引不完整，请重新提取课件文字");
    const plan = (pages: number[], section?: string) =>
      studyBatches(
        pages.map((p) => details.get(p)!),
        texts,
        settings,
        section,
        !j.supplement && context?.fork ? context.imagePages : undefined,
      );
    const parts = j.sections.length ? this.books.parts(this.books.find(j.id)!) : [];
    // Upgrade paused jobs once. Preserve every finished batch and any partial
    // page slices or targeted repair jobs, rebatching only untouched whole pages.
    if (!j.planned && j.batches.length && !j.sections.length && adaptive) {
      const i = j.batches.findIndex((b) => !b.result);
      const tail = j.batches.slice(i);
      if (
        i >= 0 &&
        tail.every(
          (b) =>
            !b.result && !b.supply && b.slices.every((s) => !s.start && s.end === texts.get(s.page)?.length),
        )
      ) {
        const remaining = unique(tail.flatMap((b) => b.slices.map((s) => s.page)));
        j.batches.splice(i, tail.length, ...plan(remaining));
      }
    }
    j.planned = true;
    if (!j.batches.length) {
      j.batches = j.sections.length
        ? parts.filter((p) => j.sections.includes(p.id)).flatMap((p) => plan(p.pages, p.id))
        : plan(j.pages);
      this.publish(j);
    }
    const session =
      context &&
      new StudySession(context, (mode) => {
        j.progress.origin = { title: j.anchor!.title, current: j.anchor!.current, mode };
        show(mode === "fork" ? "已接续课件对话" : "已匹配相关讲解");
      });
    if (!context) j.progress.origin = undefined;
    try {
      await this.generateBatches(j, signal, texts, details, parts, show, session);
    } finally {
      await session?.close();
    }
  }
  private async generateBatches(
    j: Job,
    signal: AbortSignal,
    texts: Map<number, string>,
    details: Map<number, IndexedPage>,
    parts: StudyView["parts"],
    show: (message: string) => void,
    session?: StudySession,
  ) {
    const {
      settings,
      scope: { documentId },
    } = j;
    for (let k = 0; k < j.batches.length; k++) {
      signal.throwIfAborted();
      const batch = j.batches[k];
      if (batch.result) continue;
      for (const s of batch.slices)
        if (s.start === 0)
          s.image =
            !settings.textOnly &&
            !!(details.get(s.page)?.visual || (batch.supply && details.get(s.page)?.images));
      const { slices } = batch,
        pages = unique(slices.map((s) => s.page));
      const images = slices.filter((p) => p.image).map((s) => s.page);
      const title = parts.find((p) => p.id === batch.section)?.title;
      const topic = title || texts.get(pages[0])?.split("\n")[0]?.trim().slice(0, 24);
      const group =
        (topic ? topic + " · " : "") +
        "第 " +
        pageRanges(pages) +
        " 页 · " +
        (k + 1) +
        "/" +
        j.batches.length +
        " 批";
      const previous =
        k && j.batches[k - 1].section === batch.section ? j.batches[k - 1].result?.at(-1) : undefined;
      const tail = previous ? previous.title + "\n" + previous.text.slice(-420) : "";
      if (!images.length && !slices.some((s) => s.end > s.start)) {
        batch.result = [];
        batch.missing = pages.filter((p) => details.get(p)?.visual);
      } else {
        const prompt = (materials?: string) => studyPrompt(batch, texts, j.request, title, tail, materials);
        const activity = (stage: string) => show(stage + " · " + group);
        const active = this.running.get(j.id)!;
        active.live = { pages };
        let lastText = 0;
        activity("等待模型");
        try {
          const answer = await retryAI(
            async () => {
              signal.throwIfAborted();
              return this.generate({
                prompt: prompt(),
                study: session && {
                  session,
                  batch: j.supplement ? { ...batch, supply: true } : batch,
                  texts,
                  prompt,
                },
                documentId,
                images,
                signal,
                settings,
                requestId: j.progress.id + "-" + k,
                update: ({ text, ...info }) => {
                  if (signal.aborted || !active.live) return;
                  if (text !== undefined) {
                    if (Date.now() - lastText < 400 && !Object.keys(info).length) return;
                    lastText = Date.now();
                    const headings = [...text.matchAll(/^##\s+(.+?)\s*\[[\d,，、\s～~–—至-]+\]/gm)];
                    info.heading = headings.at(-1)?.[1].slice(0, 65);
                    info.drafted = headings.length;
                    info.characters = text.trim().length;
                  }
                  active.live = { ...active.live, ...info };
                  this.publish(j, false);
                },
                activity: (stage) => {
                  if (stage === "发送材料" && !j.pending) {
                    j.pending = true;
                    this.publish(j);
                  }
                  activity(stage);
                },
                usage: (total) => {
                  if (active.live) active.live.tokens = undefined;
                  j.progress.tokens = (j.progress.tokens || 0) + total;
                },
              }).catch((error) => {
                // Never resubmit an accepted or ambiguous request on a local timeout.
                if (j.pending && !error?.requestRejected && !/429|rate limit|请求过于频繁/i.test(issue(error)))
                  throw Object.assign(Error(issue(error)), { retryable: false });
                j.pending = false;
                throw error;
              });
            },
            signal,
            (state) => {
              if (state) activity("正在重试 " + state.attempt + "/1");
            },
            { maxRetries: 1 },
          );
          j.pending = false;
          activity("校对页码");
          const parsed = parseStudy(answer.text, slices);
          // A heading alone cannot prove that a requested scan was actually read.
          batch.result = parsed.result.filter(
            (part) => !part.pages.every((page) => answer.unread?.includes(page)),
          );
          batch.missing = unique([...parsed.missing, ...(answer.unread || [])]);
          if (batch.section && !batch.result.length) batch.missing = pages;
          for (const s of slices)
            if (s.alias) {
              const target = batch.result.find((r) => r.pages.includes(s.alias!));
              if (target) target.pages = unique([...target.pages, s.page]);
              if (batch.missing.includes(s.alias)) batch.missing.push(s.page);
            }
          if (settings.textOnly)
            batch.missing = unique([...batch.missing, ...pages.filter((p) => details.get(p)?.visual)]);
        } catch (error) {
          signal.throwIfAborted();
          if (
            /context.length|context.window|too many tokens|input too long|上下文.{0,10}(超过|超限|长度)|输入过长|too large|超出上下文/i.test(
              issue(error),
            )
          ) {
            if (await session?.reduce()) {
              j.pending = false;
              k--;
              this.publish(j);
              continue;
            }
            const smaller = splitStudyBatch(batch);
            if (smaller) {
              j.pending = false;
              j.batches.splice(k, 1, ...smaller);
              k--;
              this.publish(j);
              continue;
            }
          }
          throw error;
        } finally {
          active.live = undefined;
        }
      }
      if (signal.aborted && this.running.get(j.id)?.job !== j) return;
      this.count(j);
      this.publish(j);
    }
    signal.throwIfAborted();
    requireScope(this.store, j.scope);
    if (j.progress.missing.length) {
      j.progress.state = "partial";
      j.progress.message = "部分页面待核对";
    } else if (!this.contents(j).length) {
      j.batches = [];
      j.progress.completed = 0;
      throw Error("课件中没有可整理的正文，请检查提取结果或切换读图模型");
    } else if (j.sections.length) {
      j.progress.state = "review";
      j.progress.message = "修改待确认";
    } else {
      show("保存笔记");
      this.finish(j);
    }
  }
  private finish(j: Job, choices?: PickChange[]) {
    this.store.transaction(() => {
      requireScope(this.store, j.scope);
      const book: StudyBook = this.books.find(j.id) || {
        id: j.id,
        ...j.scope,
        sections: {},
        request: j.request,
        settings: j.settings,
        elapsed: 0,
        missing: [],
      };
      if (j.sections.length) {
        const proposals = this.proposals(j, book);
        for (const c of choices || []) {
          const p = proposals.find((p) => p.id === c.id);
          if (!p || p.version !== c.version) return changed();
          this.books.adopt(book, c.id, c.version, p.suggested, c.choice);
        }
      } else {
        if (!j.supplement && Object.keys(book.sections).length) return changed();
        const contents = this.contents(j);
        if (!contents.length) throw Error("还没有可保存的内容");
        for (const p of contents) this.books.append(book, p);
        book.missing = j.progress.missing;
      }
      book.settings = j.settings;
      book.origin = j.progress.origin;
      book.tokens = j.progress.tokens;
      book.elapsed = elapsed(j.progress);
      this.store.put("studyBook", book);
      this.store.remove("studyJob", j.id);
    });
  }
  action(
    scope: StudyScope,
    id: string,
    action: "stop" | "continue" | "discard" | "keep" | "accept",
    choices?: PickChange[],
    settings?: AISettings,
  ) {
    const key = studyKey(scope),
      j = this.job(key);
    if (!j || j.progress.id !== id) return changed();
    if (action === "stop") {
      this.running.get(key)?.controller.abort();
      return;
    }
    if (this.running.has(key)) throw Error("正在整理，请先停止任务");
    if (action === "discard") this.store.remove("studyJob", key);
    else if (action === "accept" && j.progress.state === "review" && choices?.length) this.finish(j, choices);
    else if (action === "keep" && j.progress.state === "partial" && !j.sections.length) this.finish(j);
    else if (action === "continue" && j.progress.state !== "review") {
      if (settings) j.settings = settings;
      // Keep completed sections and retry only the missing pages, including read-image gaps.
      j.batches = j.batches.flatMap((b) => {
        if (!b.missing?.length) return [b];
        const retry = b.slices
          .filter((s) => b.missing!.includes(s.page))
          .map((s) => ({ ...s, alias: undefined }));
        const kept = b.slices.filter((s) => !b.missing!.includes(s.page));
        const done: StudyBatch = {
          ...b,
          slices: kept,
          missing: [],
          result: b.result
            ?.map((p) => ({ ...p, pages: p.pages.filter((n) => !b.missing!.includes(n)) }))
            .filter((p) => p.pages.length),
        };
        return [
          ...(kept.length ? [done] : []),
          ...retry.map((s) => ({ section: b.section, slices: [s], supply: true })),
        ];
      });
      j.pending = false;
      this.count(j);
      this.launch(j);
      return;
    } else throw Error("任务状态已变化，请重新打开笔记");
    this.notify(key);
  }
  removeDocument(documentId: string) {
    for (const j of this.store.all<Job>("studyJob"))
      if (j.scope.documentId === documentId) {
        this.running.get(j.id)?.controller.abort();
        this.running.delete(j.id);
        this.store.remove("studyJob", j.id);
        this.notify(j.id);
      }
  }
  close() {
    this.closed = true;
    for (const { job, controller } of this.running.values()) {
      job.progress.elapsed = elapsed(job.progress);
      job.progress.started = undefined;
      this.store.put("studyJob", job);
      controller.abort();
    }
  }
}
