import { z } from "zod";
import type { GuideQuestion } from "../shared/guide.ts";
import type { Source } from "../shared/types.ts";

export function guideJSON(text: string): unknown {
  return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
}
const questionSchema = z.object({
  complete: z.literal(true),
  questions: z.array(z.object({
    questionId: z.string().trim().min(1), type: z.string().trim().min(1),
    topics: z.array(z.string().trim().min(1)).min(1),
    task: z.string().trim().min(1), points: z.number().nonnegative().nullable(),
    scoreGroup: z.object({ questionId: z.string().trim().min(1), points: z.number().nonnegative() }).nullable().optional(),
    sourceIds: z.array(z.string()).min(1),
  })),
});
export const QUESTION_EVIDENCE_VERSION = "questions-v3-complete";
export const questionExtraction = `逐题提取试卷或作业，返回 JSON {"complete":true,"questions":[{"questionId":"原题编号，含大题与小题层级","type":"题型名称","topics":["规范知识点名称"],"task":"完整易懂地说明题目要求做什么，保留关键条件","points":null,"scoreGroup":null,"sourceIds":["真实来源ID"]}]}。完整检查题面，必要时读图。只统计实际题目，不把参考答案、重复题面或讲解算成新题。最小独立题目各记一次；每小题分数明确才填points。题目包含多个小问但只标了共用总分时，每个小问都填相同的scoreGroup:{"questionId":"共用分值的原题编号","points":组总分}，不猜小问分配。组总分必须保存在scoreGroup中，不能只写在task里；程序按组只计一次。例：二、1共8分且含(1)(2)，两条记录points均为null，scoreGroup均为{"questionId":"二、1","points":8}。单题独立计分时scoreGroup填null；不要另造大题标题记录重复计分。沿用原题号区分层级。只输出本资料、本批实际覆盖的题目；跨页同一题保持同一questionId。未读清题目必须先补读，无法确认返回complete:false，不声称完整。`;

export function parseQuestions(text: string, documentId: string, kind: GuideQuestion["kind"], sources: Source[]): GuideQuestion[] {
  const value = questionSchema.parse(guideJSON(text));
  const allowed = new Set(sources.filter(s => s.documentId === documentId).map(s => s.id));
  return value.questions.map(q => {
    const sourceIds = [...new Set(q.sourceIds.map(id => id.replace(/^source:/, "")))];
    if (sourceIds.some(id => !allowed.has(id))) throw Error("考题记录包含未经读取的来源，请核对原题");
    return { ...q, scoreGroup: q.scoreGroup || undefined, documentId, kind, sourceIds, topics: [...new Set(q.topics)] };
  });
}
export function mergeQuestions(questions: GuideQuestion[]): GuideQuestion[] {
  const records = new Map<string, GuideQuestion>();
  for (const q of questions) {
    const key = `${q.documentId}:${q.questionId.replace(/\s/g, "")}`;
    const old = records.get(key);
    if (old && old.points !== null && q.points !== null && old.points !== q.points) throw Error(`第${q.questionId}题的分值记录不一致，请核对原题`);
    if (old?.scoreGroup && q.scoreGroup && JSON.stringify(old.scoreGroup) !== JSON.stringify(q.scoreGroup)) throw Error(`第${q.questionId}题的共用分值记录不一致，请核对原题`);
    records.set(key, old ? { ...old, scoreGroup: old.scoreGroup || q.scoreGroup, points: old.points ?? q.points, task: q.task.length > old.task.length ? q.task : old.task, topics: [...new Set([...old.topics, ...q.topics])], sourceIds: [...new Set([...old.sourceIds, ...q.sourceIds])] } : structuredClone(q));
  }
  return [...records.values()];
}
export function questionStatistics(questions: GuideQuestion[]) {
  const records = mergeQuestions(questions);
  return {
    examSamples: new Set(records.filter(q => q.kind === "exam").map(q => q.documentId)).size,
    exerciseSamples: new Set(records.filter(q => q.kind === "exercise").map(q => q.documentId)).size,
    documents: [...new Set(records.map(q => q.documentId))].map(documentId => {
      const own = records.filter(q => q.documentId === documentId);
      const groups = new Map<string, number>();
      for (const q of own) if (q.scoreGroup) {
        const key = q.scoreGroup.questionId.replace(/\s/g, ""), old = groups.get(key);
        if (old !== undefined && old !== q.scoreGroup.points) throw Error(`第${q.scoreGroup.questionId}题的共用分值记录不一致，请核对原题`);
        groups.set(key, q.scoreGroup.points);
      }
      const knownPoints = [...groups.values()].reduce((n, points) => n + points, 0) + own.filter(q => !q.scoreGroup && !groups.has(q.questionId.replace(/\s/g, ""))).reduce((n, q) => n + (q.points ?? 0), 0);
      return { documentId, kind: own[0].kind, questions: own.length, knownPoints, unscoredQuestions: own.filter(q => q.points === null && !q.scoreGroup).length, sharedScoreGroups: [...groups].map(([questionId, points]) => ({ questionId, points })) };
    }),
    topics: [...new Set(records.flatMap(q => q.topics))].map(topic => {
      const own = records.filter(q => q.topics.includes(topic));
      return { topic, examPapers: new Set(own.filter(q => q.kind === "exam").map(q => q.documentId)).size, examQuestions: own.filter(q => q.kind === "exam").length, exerciseDocuments: new Set(own.filter(q => q.kind === "exercise").map(q => q.documentId)).size, exerciseQuestions: own.filter(q => q.kind === "exercise").length };
    }),
    note: "题目记录按资料ID与原题编号去重，拆出的小问单列。一个题目可涉及多个知识点，主题题数不可相加；共用分值按组只计一次，不分摊到小问或知识点。已知分值合计不包含完全未标分的题。",
  };
}
const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
export function questionIndex(questions: GuideQuestion[], sources: Source[]) {
  if (!questions.length) return "";
  const map = new Map(sources.map(s => [s.id, s]));
  const lines = ["## 考题逐题索引", "", "按原题编号记录；空白分值表示资料未单独标分。", ""];
  for (const documentId of [...new Set(questions.map(q => q.documentId))]) {
    const own = questions.filter(q => q.documentId === documentId);
    const name = sources.find(s => s.documentId === documentId)?.documentName || "资料";
    lines.push(`### ${name}`, "", "| 题号 | 题型与知识点 | 要求完成的任务 | 分值 | 原题 |", "|---|---|---|---|---|");
    for (const q of own) lines.push(`| ${cell(q.questionId)} | ${cell(q.type + " · " + q.topics.join("、"))} | ${cell(q.task)} | ${q.scoreGroup ? cell(`${q.points !== null ? `${q.points}；` : ""}${q.scoreGroup.questionId}合计${q.scoreGroup.points}分`) : q.points ?? "—"} | ${q.sourceIds.map(id => map.get(id)).filter((s): s is Source => !!s).map(s => `[第${s.page}页](source:${s.id})`).join(" ")} |`);
    lines.push("");
  }
  return lines.join("\n");
}
export function guideCitationIssues(text: string, sources: Source[], documentIds: string[]) {
  const map = new Map(sources.map(s => [s.id, s]));
  const cited = [...text.matchAll(/\]\(source:([^\s)]+)\)/g)].map(m => m[1]);
  const issues: string[] = [];
  if (cited.some(id => !map.has(id))) issues.push("包含未经读取的来源引用");
  const covered = new Set(cited.flatMap(id => map.get(id)?.documentId || []));
  const missing = documentIds.filter(id => !covered.has(id));
  if (missing.length) issues.push(`这些资料缺少有效引用：${missing.join("、")}`);
  return issues;
}
export function parseGuideReview(text: string) {
  return z.object({ issues: z.array(z.string().trim().min(1)) }).parse(guideJSON(text)).issues;
}
