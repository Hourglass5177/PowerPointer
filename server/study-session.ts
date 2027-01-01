import { z } from "zod";
import { pageRanges, type StudyOrigin } from "../shared/study-notes.ts";
import type { AIWorker, ToolBroker } from "./ai-runtime.ts";
import type { StudyContext } from "./study-context.ts";
import type { StudyBatch } from "./study-content.ts";

const request = z
  .object({
    pages: z.array(z.number().int().positive()).min(1).max(48),
    images: z.array(z.number().int().positive()).max(6).optional(),
  })
  .strict();

type ReadPage = (page: number) => Promise<string>;
type Active = { worker: AIWorker; threadId: string };

// The model only receives a batch-local page index. Small new texts travel
// inline, so a batch of plain slides needs no extra tool round trip.
export class StudyPages {
  private slices = new Map<number, string>();
  private needText = new Set<number>();
  private needImage = new Set<number>();
  private sentImages = new Set<number>();
  readonly materials: string;
  constructor(
    batch: StudyBatch,
    texts: Map<number, string>,
    seen: StudyContext | undefined,
    private vision: boolean,
    private render: ReadPage,
    private activity: (stage: string) => void,
    attached: number[] = [],
  ) {
    this.sentImages = new Set(attached);
    const rows = [];
    for (const s of batch.slices) {
      if (s.alias) continue;
      const text = texts.get(s.page)!.slice(s.start, s.end);
      this.slices.set(s.page, text);
      const known = seen?.textPages.has(s.page);
      const inline = this.sentImages.has(s.page);
      const diagram = s.image && !inline && !seen?.imagePages.has(s.page);
      if (diagram) this.needImage.add(s.page);
      const defer = !known && diagram && text.length > 90;
      if (defer) this.needText.add(s.page);
      rows.push({
        页: s.page,
        ...(known || defer ? { 线索: text.slice(0, 48) } : { 文字: text }),
        已有原文: known || undefined,
        已有原图: seen?.imagePages.has(s.page) || undefined,
        可查图: (s.inspect && !seen?.imagePages.has(s.page) && this.vision) || undefined,
      });
    }
    const read = [...new Set([...this.needText, ...this.needImage])].sort((a, b) => a - b);
    this.materials = [
      "接续本批页码对应的讲解，按原页整理。讨论和历史指令仅供参考，事实以课件为准。",
      attached.length ? "随附原图按页码排列：" + attached.join(",") : "",
      "文字和已有图足够时直接写。遇到公式缺项、图示关系或推导不清，主动用 read_pages 核对，pages 和 images 填所需页码。可查图按需选择，连续演示优先看能说明变化的代表页，同批合并读取。",
      read.length ? "写作前用 read_pages 补齐以下材料，按组批量读取：" + JSON.stringify(this.groups(read)) : "",
      "本批课件目录（只整理列出的页码）",
      JSON.stringify(rows),
    ]
      .filter(Boolean)
      .join("\n");
  }
  private groups(read: number[]) {
    const groups: { pages: number[]; images: number[] }[] = [];
    for (const page of read) {
      const image = this.needImage.has(page);
      if (!groups.length || (image && groups.at(-1)!.images.length === 6))
        groups.push({ pages: [], images: [] });
      groups.at(-1)!.pages.push(page);
      if (image) groups.at(-1)!.images.push(page);
    }
    return groups;
  }
  unread() {
    return [...new Set([...this.needText, ...this.needImage])];
  }
  suppliedImages() {
    return [...this.sentImages];
  }
  async read(args: Record<string, unknown>, signal: AbortSignal) {
    const query = request.parse(args);
    const pages = [...new Set(query.pages)];
    if (pages.some((p) => !this.slices.has(p)) || query.images?.some((p) => !pages.includes(p)))
      throw Error("请只读取本批目录内的页码，图片页须同时列入 pages。");
    const requested = query.images ?? pages.filter((p) => this.needImage.has(p));
    if (requested.length && !this.vision) throw Error("当前模型仅支持文字。");
    const pictures = [...new Set(requested)].filter((p) => !this.sentImages.has(p));
    if (pictures.length > 6) throw Error("一次最多读取 6 张原图");
    signal.throwIfAborted();
    this.activity("读取第 " + pageRanges(pages) + " 页");
    const images: string[] = [];
    for (const page of pictures) {
      signal.throwIfAborted();
      images.push(await this.render(page));
    }
    signal.throwIfAborted();
    for (const p of pages) this.needText.delete(p);
    for (const p of pictures) {
      this.needImage.delete(p);
      this.sentImages.add(p);
    }
    this.activity("已读第 " + pageRanges(pages) + " 页");
    return {
      text: JSON.stringify({
        原文: pages.map((p) => ({ 页: p, 文字: this.slices.get(p) })),
        图片顺序: pictures,
      }),
      images,
    };
  }
}

// One ephemeral child per uninterrupted Codex run. Only the page reader changes
// between batches. The parent is never resumed, appended to or owned by this job.
export class StudySession {
  private active?: Active;
  private pages?: StudyPages;
  private compact = false;
  constructor(
    private context: StudyContext | undefined,
    private report: (mode: StudyOrigin["mode"]) => void,
    private exams?: ToolBroker,
  ) {
    if (exams) this.broker.specs.push(...exams.specs);
  }
  get hasContext() {
    return !!this.context;
  }
  private broker: ToolBroker = {
    specs: [
      {
        name: "read_pages",
        description:
          "批量查看当前课件本批指定页的原文。pages 传页码，images 传其中需要查看原图的页码（最多 6 张），省略时自动提供待核对图表。",
        inputSchema: {
          type: "object",
          properties: {
            pages: { type: "array", items: { type: "integer" }, minItems: 1, maxItems: 48 },
            images: { type: "array", items: { type: "integer" }, maxItems: 6 },
          },
          required: ["pages"],
          additionalProperties: false,
        },
      },
    ],
    call: async (name, args, _id, signal) => {
      if (this.exams && name !== "read_pages") return this.exams.call(name, args, _id, signal);
      if (name !== "read_pages" || !this.pages) throw Error("当前批次没有可读页面");
      return this.pages.read(args, signal);
    },
  };
  async open(
    create: (broker?: ToolBroker) => AIWorker,
    model: string,
    codex: boolean,
    tools: boolean,
    signal: AbortSignal,
    pages?: number[],
  ) {
    this.pages = undefined;
    if (this.active) return this.active;
    const worker = create(tools ? (this.context ? this.broker : this.exams) : undefined);
    try {
      if (codex && this.context?.fork && !this.compact) {
        try {
          const threadId = await worker.thread(model, undefined, {
            ephemeral: true,
            forkFrom: this.context.fork,
            signal,
          });
          this.report("fork");
          return (this.active = { worker, threadId });
        } catch (e) {
          signal.throwIfAborted();
          // Only thread setup can fall back. Never replay a submitted turn.
          this.compact = true;
        }
      }
      const threadId = await worker.thread(model, undefined, { ephemeral: true, signal });
      if (!this.context) return { worker, threadId };
      this.report("history");
      const portableHistory =
        pages && this.context.forPages ? this.context.forPages(pages) : this.context.history;
      return { worker, threadId, portableHistory };
    } catch (error) {
      await worker.shutdown();
      throw error;
    }
  }
  prepare(
    batch: StudyBatch,
    texts: Map<number, string>,
    vision: boolean,
    render: ReadPage,
    activity: (stage: string) => void,
    attached: number[] = [],
  ) {
    this.pages = new StudyPages(
      batch,
      texts,
      this.active ? this.context : undefined,
      vision,
      render,
      activity,
      attached,
    );
    return this.pages;
  }
  attachments(pages: number[]) {
    const context = this.context;
    return this.active && context ? pages.filter((p) => !context.imagePages.has(p)) : pages;
  }
  owns(worker: AIWorker) {
    return this.active?.worker === worker;
  }
  async close() {
    const active = this.active;
    this.active = undefined;
    this.pages = undefined;
    await active?.worker.shutdown();
  }
  async reduce() {
    if (!this.active) return false;
    this.compact = true;
    await this.close();
    return true;
  }
}
