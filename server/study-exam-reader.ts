import { z } from "zod";
import type { Course } from "../shared/types.ts";
import type { ToolBroker } from "./ai-runtime.ts";
import type { Store } from "./store.ts";
import { examEvidence, formatExamMarks, searchExamQuestions, type ExamIndex } from "./study-exams.ts";

const search = z
  .object({
    terms: z.array(z.string().trim().min(1).max(64)).min(1).max(12),
    offset: z.number().int().nonnegative().default(0),
  })
  .strict();
const read = z
  .object({
    pages: z
      .array(z.string().regex(/^P[1-9]\d*:[1-9]\d*$/))
      .min(1)
      .max(6),
    images: z.boolean().default(false),
  })
  .strict();

// Only the current course's indexed papers have a P-number. No file names,
// arbitrary document IDs or page numbers from the lecture are accepted here.
export class StudyExamReader implements ToolBroker {
  private shown = new Set<string>();
  private opened: Set<string>;
  constructor(
    private store: Store,
    private courseId: string,
    private index: ExamIndex,
    private activity: (label: string, pages: Set<string>) => void,
    private render?: (documentId: string, page: number) => Promise<string>,
    previous?: string[],
  ) {
    this.opened = new Set(previous);
  }
  readonly specs = [
    {
      name: "search_exam_questions",
      description:
        "跨全部收录试卷检索题意、标签，terms 传一组关键词或同义词，任意命中。返回编号、卷号:页码、题号、标签、题意。可传下一页 offset。",
      inputSchema: {
        type: "object",
        properties: {
          terms: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 12 },
          offset: { type: "integer", minimum: 0 },
        },
        required: ["terms"],
        additionalProperties: false,
      },
    },
    {
      name: "read_exam_pages",
      description:
        "核对试卷原页。pages 填卷号:页码列表，如 P1:2、P2:4。图表或扫描件可设 images=true 取原图。",
      inputSchema: {
        type: "object",
        properties: {
          pages: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 6 },
          images: { type: "boolean" },
        },
        required: ["pages"],
        additionalProperties: false,
      },
    },
  ];
  private checkScope() {
    const c = this.store.get<Course>("course", this.courseId);
    if (
      !c ||
      c.knowledgeStale ||
      c.knowledgeRevisionId !== this.index.revision ||
      this.index.paperIds.some(
        (id) =>
          !c.documentIds.includes(id) || !c.selectedDocumentIds.includes(id) || !this.store.document(id),
      )
    )
      throw Error("试卷范围已变更，请重新核对课程总览");
  }
  evidence(text: string, tools: boolean) {
    this.checkScope();
    this.shown.clear();
    return examEvidence(this.index, text, this.shown, tools);
  }
  format(text: string) {
    return formatExamMarks(this.index, text, this.shown);
  }
  async call(name: string, args: Record<string, unknown>, _id: string, signal: AbortSignal) {
    signal.throwIfAborted();
    this.checkScope();
    if (name === "search_exam_questions") {
      const { terms, offset } = search.parse(args);
      this.activity("检索试题 · " + terms.join("、").slice(0, 40), this.opened);
      return { text: searchExamQuestions(this.index, terms, offset, this.shown) };
    }
    if (name !== "read_exam_pages") throw Error("未授权的笔记工具");
    const query = read.parse(args);
    if (query.images && !this.render) throw Error("当前模型仅支持文字");
    const pages = [...new Set(query.pages)].map((key) => {
      const [paper, page] = key.slice(1).split(":").map(Number);
      const id = this.index.paperIds[paper - 1];
      if (!id || page > this.store.document(id)!.pages) throw Error("请使用收录试卷内的有效页码");
      return { key, page, id };
    });
    const rows = [],
      images: string[] = [];
    const lookup = this.store.db.prepare("SELECT text FROM pages WHERE doc=? AND page=?");
    for (const { key, page, id } of pages) {
      signal.throwIfAborted();
      this.activity("查阅原卷 · " + key, this.opened);
      const text = (lookup.get(id, page) as { text: string } | undefined)?.text.trim();
      if (query.images) images.push(await this.render!(id, page));
      const questions = [...this.index.items.values()]
        .filter((q) => q.ref.documentId === id && q.pages.includes(page))
        .map((q) => [q.id, q.ref.question]);
      rows.push({ 原页: key, 题号: Object.fromEntries(questions), 文字: text, 有原图: query.images });
    }
    signal.throwIfAborted();
    this.checkScope();
    for (const row of rows) {
      if (!row.文字 && !row.有原图) continue;
      this.opened.add(row.原页);
      for (const id of Object.keys(row.题号)) this.shown.add(id);
    }
    this.activity("已查原卷 " + this.opened.size + " 页", this.opened);
    return { text: JSON.stringify(rows), images };
  }
}
