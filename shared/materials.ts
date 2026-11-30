export const materialPurposes = ["lecture", "review", "exam", "exercise", "reference", "mixed", "unknown"] as const;
export type MaterialPurpose = typeof materialPurposes[number];
export const materialPurposeLabels: Record<MaterialPurpose, string> = { lecture: "课件", review: "复习资料", exam: "往年试卷", exercise: "练习", reference: "参考资料", mixed: "混合资料", unknown: "未分类" };
export interface MaterialContext {
  id: string;
  documentId: string;
  courseId: string;
  note: string;
  purpose: MaterialPurpose;
  reason: string;
  purposeSourceIds?: string[];
  updatedAt: string;
}
export function classifyMaterial(name: string, text = ""): Pick<MaterialContext, "purpose" | "reason"> {
  const checks: [MaterialPurpose, RegExp][] = [
    ["exam", /试卷|往年|真题|past[ -]?paper|exam(?:ination)?\s*(paper|20\d\d)/i],
    ["review", /复习|考纲|考试范围|review|revision|study\s*guide/i],
    ["exercise", /习题|练习|作业|exercise|homework|problem\s*set/i],
    ["lecture", /课件|讲义|lecture|slides|课程大纲/i],
    ["reference", /参考|教材|参考文献|reference|textbook/i],
  ];
  const byName = checks.filter(([, pattern]) => pattern.test(name));
  const found = byName.length ? byName : checks.filter(([, pattern]) => pattern.test(text.slice(0, 2500)));
  return { purpose: found.length > 1 ? "mixed" : found[0]?.[0] || "unknown", reason: found.length ? `根据${byName.length ? "文件名" : "首页内容"}中的“${found.map(([, pattern]) => (byName.length ? name : text.slice(0, 2500)).match(pattern)?.[0]).join("、")}”初步识别，需结合正文确认。` : "缺少明确用途线索，待阅读正文后确认。" };
}
