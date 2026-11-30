import { useEffect, useState } from "react";
import type { AIModel } from "../shared/types.ts";
import type { AIExecutionPolicy, ApplicationPolicy, ModelCapacity } from "../shared/ai-policy.ts";
import { api } from "./api.ts";

export function LimitField({ label, value, onChange, defaultValue, zero = false, scale = 1 }: { label: string; value?: number | null; defaultValue?: number; zero?: boolean; scale?: number; onChange: (n: number | null) => void }) {
  const effective = value === undefined ? defaultValue : value;
  return <label className="ai-field">{label}<span className="ai-limit-field"><input type="checkbox" checked={effective != null} onChange={e => onChange(e.target.checked ? defaultValue ?? scale : null)} />指定<input type="number" min={zero ? 0 : 1} step={1} disabled={effective == null} value={effective == null ? "" : effective / scale} placeholder="不限" onChange={e => { const n = e.target.valueAsNumber; onChange(Number.isFinite(n) ? n * scale : null); }} />{effective == null && <small>不限</small>}</span></label>;
}
export function ModelExecutionSettings({ model, connectionId, protocol, onSaved }: { model: AIModel; connectionId: string; protocol: string; onSaved: () => Promise<unknown> }) {
  const [execution, setExecution] = useState<AIExecutionPolicy>(model.execution || {});
  const [capacity, setCapacity] = useState<ModelCapacity>(model.capacity?.source === "user" ? model.capacity : {});
  const [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const fields: [keyof AIExecutionPolicy, string][] = [
    ...(protocol === "codex" ? [] : [["maxRequests", "每次任务的模型请求次数"] as [keyof AIExecutionPolicy, string]]),
    ["maxToolCalls", "每次任务的应用工具调用次数"], ["maxRevisions", "每次任务的自动修订次数"], ["maxConcurrent", "此模型同时运行的任务数"],
    ...(protocol === "codex" ? [] : [["outputTokens", "每次响应的输出 Token"] as [keyof AIExecutionPolicy, string]]),
    ["batchPages", "总览每批读取页数"], ["batchImages", "总览每批读取图片数"], ["requestTimeoutMs", "请求等待时间（秒）"], ["maxRetries", "临时故障重试次数（0 为不重试）"],
  ];
  return <details className="ai-advanced"><summary>容量与运行设置</summary>
    <p className="muted">除临时故障默认重试 4 次外，应用默认不限制次数和等待时间。读取批次会继续处理剩余内容。</p>
    {protocol === "codex" && <p className="muted">Codex 内部模型请求次数和单次输出长度由 CLI 管理；这里的工具次数仅统计应用提供的工具。</p>}
    <div className="ai-policy-grid">{fields.map(([key, label]) => <LimitField key={key} label={label} value={execution[key]} defaultValue={key === "maxRetries" ? 4 : undefined} zero={key === "maxRetries"} scale={key === "requestTimeoutMs" ? 1000 : 1} onChange={value => setExecution(old => ({ ...old, [key]: value }))} />)}</div>
    <p className="muted">容量由服务提供；未知时不会假定窗口大小。填写以下值可补充模型的实际容量。</p>
    {model.capacity?.source === "service" && <p>服务容量：输入 {model.capacity.inputTokens ?? "未知"}；输出 {model.capacity.outputTokens ?? "未知"}；总上下文 {model.capacity.contextTokens ?? "未知"} Token。</p>}
    <div className="ai-policy-grid">{([["inputTokens", "输入容量"], ["outputTokens", "输出容量"], ["contextTokens", "总上下文容量"]] as const).map(([key, label]) => <label className="ai-field" key={key}>{label}（Token）<input type="number" min={1} step={1} placeholder="使用服务提供的值" value={capacity[key] ?? ""} onChange={e => setCapacity(old => ({ ...old, [key]: Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : undefined }))} /></label>)}</div>
    <button disabled={busy || !connectionId} onClick={async () => { setBusy(true); setMessage(""); try { await api(`/ai/connections/${encodeURIComponent(connectionId)}/model-policy`, { method: "PUT", body: JSON.stringify({ model: model.model, execution, capacity: Object.values(capacity).some(v => typeof v === "number") ? capacity : undefined }) }); await onSaved(); setMessage("运行设置已保存"); } catch (e) { setMessage((e as Error).message); } finally { setBusy(false); } }}>保存运行设置</button>
    {message && <p role="status">{message}</p>}
  </details>;
}
export function ApplicationExecutionSettings() {
  const [draft, setDraft] = useState<ApplicationPolicy>(), [message, setMessage] = useState("");
  useEffect(() => { api<ApplicationPolicy>("/ai/runtime-policy").then(setDraft).catch(e => setMessage(e.message)); }, []);
  if (!draft) return <p>{message || "正在读取运行设置…"}</p>;
  return <section className="ai-center-section"><h3>应用运行设置</h3><p>默认不限。设置并发数后超出的任务等待运行；同一会话及有先后依赖的步骤始终按顺序执行。</p>
    {([["maxConcurrent", "全应用同时运行的模型任务数"], ["backgroundConcurrent", "同时运行的后台模型任务数"], ["connectionTimeoutMs", "连接检查等待（秒）"], ["importTimeoutMs", "导入转换等待（秒）"], ["startupTimeoutMs", "应用启动等待（秒）"]] as const).map(([key, label]) => <LimitField key={key} label={label} value={draft[key]} scale={key.endsWith("Ms") ? 1000 : 1} onChange={value => setDraft({ ...draft, [key]: value })} />)}
    <button onClick={async () => { try { await api("/ai/runtime-policy", { method: "PUT", body: JSON.stringify(draft) }); setMessage("运行设置已保存"); } catch (e) { setMessage((e as Error).message); } }}>保存运行设置</button>{message && <p role="status">{message}</p>}
  </section>;
}
