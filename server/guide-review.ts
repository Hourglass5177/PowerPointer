import { z } from "zod";
import { guideStages, type GuideQuestion, type GuideReview } from "../shared/guide.ts";
import type { Source } from "../shared/types.ts";
import { guideCitationIssues, guideJSON, questionStatistics } from "./guide-quality.ts";

// Keep the exact questions for synthesis, but group repeated document IDs and metadata.
// The full index is appended locally once, after editing.
export function assessmentEvidence(questions: GuideQuestion[]) {
  if (!questions.length) return "";
  const documents = [...new Set(questions.map(q => q.documentId))].map(id => {
    const own = questions.filter(q => q.documentId === id);
    return { id, rows: own.map(q => [q.kind, q.questionId, q.type, q.topics, q.task, q.points, q.sourceIds, q.scoreGroup]) };
  });
  return `逐题证据，每行依次为类别、题号、题型、主题、原题要求、分值、来源、共用分值。按原始数字归纳，逐题索引由本地附加。\n${JSON.stringify(documents)}\n程序统计：${JSON.stringify(questionStatistics(questions))}`;
}

const patch = z.object({
  line: z.number().int().positive(),
  before: z.string().min(1).max(1500),
  after: z.string().min(1).max(2200),
  reason: z.string().trim().min(1).max(300),
});
const response = z.object({
  edits: z.array(patch).max(64).optional(),
  issues: z.array(z.string().trim().min(1)).optional(),
}).refine(v => v.edits || v.issues);

export function reviewRequest(body: string, review: GuideReview, documents: {id: string; name: string}[],
  questions: GuideQuestion[], sources: Source[]) {
  const previous = review.rounds.at(-1);
  const lines = body.split("\n");
  const focus = new Set(previous?.lines || []);
  const visible = new Set<number>();
  if (previous) {
    for (const i of focus) for (let n = i - 2; n <= i + 2; n++) visible.add(n);
  }
  const excerpt = lines.map((text, i) => text.trim() && (!previous || visible.has(i + 1))
    ? `L${i + 1} ${text}` : "").filter(Boolean).join("\n");
  const issues = guideCitationIssues(body, sources, documents.map(d => d.id));
  const cited = new Set([...excerpt.matchAll(/\]\(source:([^\s)]+)\)/g)].map(m => m[1]));
  // Focused checks can verify the changed lines against the original page without
  // another tool call. Keep the full pass light and let it request pages as needed.
  let remaining = previous ? 6000 : 0;
  const refs = sources.filter(s => cited.has(s.id)).map(s => {
    const text = s.text.length <= remaining && s.text.length <= 1200 ? s.text : "";
    remaining -= text.length;
    return { ...s, text, image: false, coverage: "excerpt" as const };
  });
  const stats = questions.length ? questionStatistics(questions) : undefined;
  const counts = stats && {
    ...stats,
    topics: stats.topics.filter(t => excerpt.includes(t.topic)),
    documents: previous ? stats.documents.filter(d => refs.some(s => s.documentId === d.documentId)) : stats.documents,
  };
  const scope = previous
    ? `${guideStages.verify}目标行号：${[...focus].join("、")}。上下文供理解。上轮修改：${JSON.stringify(previous.reasons)}`
    : guideStages.edit;
  const prompt = [
    scope,
    "只修改有实质问题的局部。保留学习要求、术语、表格、公式和正确的引用。仅在确有疑问时按需查阅相关原页。逐题索引已由程序生成。",
    "仅返回 JSON 对象，结构为 " + JSON.stringify({ edits: [{ line: 1, before: "该行中唯一的原文片段", after: "替换片段", reason: "简述修正内容" }], issues: [] }),
    "line 是 L 后的行号。before 必须原样连续匹配，补充说明时在 after 中保留原片段并追加解释。每项限单行，保持 Markdown 结构，使用已有或本次查证的 source 链接。只输出修改片段。无法安全改正的重要问题写入 issues 字符串数组。通过时两个数组都为空。",
    issues.length ? "本地检查需要修复：" + JSON.stringify(issues) : "",
    counts ? "原题统计（仅展示正文提及的主题）：" + JSON.stringify(counts) : "",
    "资料目录：" + JSON.stringify(documents),
    "待核查文本（行号仅用于定位）：\n" + excerpt,
  ].filter(Boolean).join("\n");
  return { prompt, refs, focus };
}

export function applyReview(body: string, text: string, focus: Set<number>, sources: Source[], ids: string[]) {
  const round: GuideReview["rounds"][number] = { reasons: [], lines: [], pending: [] };
  const pending = round.pending!;
  const lines = body.split("\n");
  let result: z.infer<typeof response>;
  try { result = response.parse(guideJSON(text)); }
  catch {
    pending.push("审稿结果格式异常，已保留原稿。");
    return { body, round };
  }
  pending.push(...(result.issues || []));
  const accepted: { line: number; start: number; end: number; after: string; reason: string }[] = [];
  const allowed = new Set(sources.filter(s => !s.deleted && ids.includes(s.documentId)).map(s => s.id));
  for (const { line, before, after, reason } of result.edits || []) {
    if (before === after) continue;
    const original = lines[line - 1] || "";
    const start = original.indexOf(before), end = start + before.length;
    const invalid = (focus.size && !focus.has(line)) || start < 0 || start !== original.lastIndexOf(before) ||
      !before.trim() || !after.trim() || /[\r\n]/.test(after) || /<!--|<script\b/i.test(after) ||
      accepted.some(e => e.line === line && e.start < end && start < e.end);
    if (invalid) { pending.push("需核对原文位置 · " + reason); continue; }
    accepted.push({ line, start, end, after, reason });
  }
  // Resolve offsets against the original text. Validate each line as a unit, including
  // links that cross a patch boundary. A failed edit must never erase a valid draft.
  const edited = [...lines];
  for (const line of new Set(accepted.map(e => e.line))) {
    const edits = accepted.filter(e => e.line === line).sort((a,b) => b.start - a.start);
    const original = lines[line - 1];
    let next = original;
    for (const edit of edits) next = next.slice(0, edit.start) + edit.after + next.slice(edit.end);
    const links = (s: string) => [...s.matchAll(/\]\(source:([^\s)]+)\)/g)].map(m => m[1]);
    const prefix = (s: string) => s.match(/^\s*(?:#{1,6}\s|[-*+]\s|\d+\.\s|\||`{3}|~{3})/)?.[0] || "";
    if (links(next).some(id => !allowed.has(id)) || links(next).length < links(original).length ||
      (next.match(/\]\(source:/g) || []).length !== links(next).length ||
      prefix(next) !== prefix(original) || (original.trimStart().startsWith("|") && next.split("|").length !== original.split("|").length)) {
      pending.push("需核对引用或格式 · " + edits[0].reason);
      continue;
    }
    edited[line - 1] = next;
    round.lines.push(line);
    round.reasons.push(...edits.map(e => e.reason));
  }
  const next = edited.join("\n");
  const byId = new Map(sources.map(s => [s.id, s.documentId]));
  const coverage = (value: string) => new Set([...value.matchAll(/\]\(source:([^\s)]+)\)/g)]
    .map(m => byId.get(m[1])).filter(Boolean));
  const updated = coverage(next);
  if ([...coverage(body)].some(id => !updated.has(id))) {
    return { body, round: { lines: [], reasons: [], pending: [...pending, "修订会破坏原有资料引用，已保留原稿。"] } };
  }
  return { body: next, round };
}
