import { useEffect, useState } from "react";
import { activeStates, stateLabels, type Turn, type TurnProgress } from "../../shared/types.ts";

const labels: Record<TurnProgress["stage"], string> = {
  queued: "等待处理", materials: "准备当前页", background: "载入学习背景",
  compressing: "压缩上下文", connecting: "连接模型", thinking: "模型正在处理",
  reading: "查阅资料", reviewing: "检查总览改稿", answering: "正在回答",
};
export function TurnStatus({ turn }: { turn: Turn }) {
  const active = activeStates.includes(turn.state);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active, turn.id, turn.startedAt]);
  const elapsed = active ? now - Date.parse(turn.startedAt || turn.createdAt) : turn.durationMs;
  const seconds = Math.max(0, Math.floor((elapsed || 0) / 1000));
  const duration = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  const progress = active ? turn.progress : undefined;
  const measured = progress?.total && progress.completed !== undefined;
  if (!active && turn.state === "completed" && elapsed === undefined) return null;
  return <div className={`message-status turn-progress ${turn.state}`}>
    <div className="turn-progress-line">
      <span role="status">{active && <span className="status-dot" />}{progress ? labels[progress.stage] : stateLabels[turn.state]}{measured ? ` · ${progress.completed}/${progress.total}` : ""}</span>
      {(active || elapsed !== undefined) && <time aria-label={`${active ? "已用时" : "用时"} ${duration}`} aria-live="off">{active ? "已用时" : "用时"} {duration}</time>}
    </div>
    {progress?.detail && <p>{progress.detail}</p>}
    {measured && <progress aria-label={labels[progress.stage]} value={progress.completed} max={progress.total} />}
  </div>;
}
