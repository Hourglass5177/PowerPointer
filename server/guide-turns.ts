import { ExecutionBudget, type AIExecutionPolicy } from "../shared/ai-policy.ts";
import type { GuideSubmissionFeedback } from "./guide-submissions.ts";

type Response = { text: string; status: string; turnId: string };
type History = { role: "user" | "assistant"; text: string }[];

export async function runGuideTurns(
  prompt: string,
  run: (prompt: string, previous: History) => Promise<Response>,
  settle: () => Promise<GuideSubmissionFeedback[]>,
  signal: AbortSignal,
  policy: AIExecutionPolicy = {},
) {
  const previous: History = [];
  const budget = new ExecutionBudget(policy);
  for (let round = 0; ; round++) {
    signal.throwIfAborted();
    const response = await run(prompt, previous);
    signal.throwIfAborted();
    if (response.status !== "completed") return response;
    const feedback = await settle();
    signal.throwIfAborted();
    if (!feedback.length) return response;
    const last = feedback.at(-1)!;
    if (last.result.error) throw Error(last.result.error);
    if (!last.result.issues?.length) return { ...response, text: "改稿已保存并通过审稿，可预览后采用为当前总览。" };
    budget.revision();
    previous.push({ role: "user", text: prompt }, { role: "assistant", text: response.text });
    prompt = `这是应用返回的后台审稿结果，不是新的用户要求：${JSON.stringify(last.result)}。\n` + (last.result.issues?.length
      ? `请只修复列出的具体问题，保留其余内容、个人学习安排和有效引用，提交一次完整修订稿。当前已保存草稿：\n${last.draft}`
      : "完整改稿已保存并通过审稿。请向用户简述实际修改，说明可以预览后采用；不要再次提交，不要声称已替用户采用。");
  }
}
