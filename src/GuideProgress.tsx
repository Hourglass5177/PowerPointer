import type { GuideReview } from "../shared/guide.ts";
import type { GuideActivity, GuideProgress, GuideUsage, GuideWork } from "../shared/guide.ts";
import type { KnowledgeRevision } from "../shared/types.ts";

const phases = [
  ["preparing", "索引", "整理资料目录"],
  ["planning", "规划", "安排阅读重点"],
  ["analyzing", "分析", "逐份分析资料"],
  ["synthesizing", "撰写", "撰写课程总览"],
  ["reviewing", "审稿", "核对讲解与出处"],
];
const labels: Record<GuideActivity, string> = {
  waiting: "排队中", indexing: "本地索引", rendering: "本地配图", checking: "连接模型",
  sending: "等待模型响应", thinking: "模型分析中", writing: "正在生成", searching: "补充查阅", compressing: "整理上下文",
};

export function GuideTokens({ usage }: { usage: GuideUsage }) {
  return <div className="guide-token-line">
    <span>已报告的 Token</span><span>输入 <b>{usage.input.toLocaleString()}</b></span>
    {usage.cachedInput !== undefined && <span>其中缓存命中 <b>{usage.cachedInput.toLocaleString()}</b></span>}
    <span>输出 <b>{usage.output.toLocaleString()}</b></span>
  </div>;
}

function WorkRow({ work }: { work: GuideWork }) {
  const total = work.activity === "rendering" ? work.images : work.activity === "indexing" ? work.pages : undefined;
  const context = [
    work.stage === "questions" ? "提取考题" : work.stage === "revision" ? "修订草稿" : "",
    work.batches && work.batches > 1 ? `第 ${work.batch}/${work.batches} 批` : "",
    work.pages && work.activity !== "indexing" ? `${work.pages} 页` : "",
    work.images && work.activity !== "rendering" ? `${work.images} 张图` : "",
  ].filter(Boolean).join(" · ");
  return <li>
    <div className="guide-job-title"><strong title={work.title}>{work.title}</strong>{context && <small>{context}</small>}</div>
    <div className="guide-job-state">
      <span>{labels[work.activity]}{total ? ` ${work.prepared || 0}/${total} ${work.activity === "rendering" ? "张" : "页"}` :
        work.activity === "writing" && work.characters ? ` · ${work.characters.toLocaleString()} 字` : ""}</span>
      {!!total && <progress aria-label={work.title + labels[work.activity]} value={work.prepared || 0} max={total} />}
    </div>
  </li>;
}

export function reviewLabel(review: GuideReview) {
  const count = review.rounds.length;
  if (review.stage === "kept") return `保留稿 · 已审 ${count} 轮`;
  if (review.stage === "skipped") return "已检查引用";
  if (review.stage === "attention") return "有待确认的问题";
  if (review.stage === "done") return `已审 ${count} 轮`;
  const action = review.stage === "focused" ? "复核修改" : "全文审稿";
  return `${action} · 第 ${Math.min(count + 1, review.limit)}/${review.limit} 轮`;
}

export function ReviewLog({ review }: { review: GuideReview }) {
  if (!review.rounds.length) return null;
  return (
    <div className="guide-review-log">
      {review.rounds.map((round, i) => (
        <details key={i}>
          <summary>
            第 {i + 1} 轮 · {round.lines.length ? `修改 ${round.lines.length} 处`
              : round.reasons.length ? `${round.reasons.length} 条意见` : round.pending?.length ? "待确认" : "通过"}
          </summary>
          {!!round.reasons.length && <ul>{round.reasons.map((reason, n) => <li key={n}>{reason}</li>)}</ul>}
          {round.pending?.map((item,n) => <p key={n}>{item}</p>)}
          {!round.pending?.length && !round.reasons.length && <p>本轮核对完成，保留原文。</p>}
        </details>
      ))}
    </div>
  );
}

export function GuideStatus({ task, live, elapsed }: { task: KnowledgeRevision; live?: GuideProgress; elapsed: string }) {
  const current = Math.max(0, phases.findIndex(([id]) => id === task.phase));
  const total = task.documentIds.length, done = live?.completed ?? task.analyzedDocumentIds?.length ?? 0;
  const reused = live?.reused ?? task.reused ?? 0;
  const active = live?.active || [];
  const failures = task.tasks?.filter(t => t.state === "failed") || [];
  const usage = live?.usage ?? task.guideUsage;
  const working = active.filter(w => w.activity !== "waiting");
  const review = task.phase === "reviewing" ? live?.review || task.review : undefined;
  const paused = task.state === "paused";
  const detail = review?.draftKey ? `已分析 ${done}/${total} 份` : paused ? (task.tasks ? "阅读计划已保留" : "进度已保留")
    : current === 0 ? `已索引 ${live?.indexed || 0}/${total} 份`
    : current === 1 ? `共 ${total} 份资料，${task.total.toLocaleString()} 页`
    : `已完成 ${done}/${total} 份${reused ? `，复用 ${reused} 份` : ""}`;
  return <section className="guide-progress" aria-label="课程总览进度">
    <div className="guide-progress-top">
      <strong role="status">{review?.stage === "attention" ? "草稿待确认" : paused ? "生成已暂停" : task.state === "failed" ? "生成中断" : review ? reviewLabel(review) : phases[current][2]}</strong>
      <span>{detail}<time>{elapsed}</time></span>
    </div>
    <ol className="guide-phase-rail" aria-label="生成阶段">
      {phases.map(([id, name], i) => <li key={id} data-state={i < current ? "done" : i === current ? "now" : "next"} aria-current={i === current ? "step" : undefined}>{name}</li>)}
    </ol>
    {review && <ReviewLog review={review} />}
    {review?.stage === "attention" && task.qualityIssues?.map(issue => <p className="guide-error" key={issue}>{issue}</p>)}
    {paused && review?.draftKey ? null : paused ? <p>{done ? `已完成 ${done} 份资料，继续时会接着处理剩余步骤。` : "继续时会沿用已完成的步骤。"}</p> : <>
      {!!working.length && <ul className="guide-work-list">{working.map(w => <WorkRow key={w.id} work={w} />)}</ul>}
      {active.length > working.length && <p>{active.length - working.length} 项正在排队</p>}
      {working.length > 0 && working.every(w => ["rendering", "indexing"].includes(w.activity)) && <p>正在本机处理，这一步不消耗模型额度。</p>}
      {task.retries?.map(retry => <p role="status" key={retry.sessionId + retry.key}>{retry.title} · {retry.message}第 {retry.attempt} 次重试{retry.maxRetries === null ? "" : `，最多 ${retry.maxRetries} 次`}。</p>)}
      {failures.map(t => <p className="guide-error" key={t.id}>{t.title} · {t.error}</p>)}
    </>}
    {usage && <GuideTokens usage={usage} />}
  </section>;
}
