import { effortLabel } from "../shared/ai.ts";
import { LimitField } from "./AIExecutionSettings.tsx";
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import type { Reader } from "./useReader.ts";
import { ModelSelect, selectedModel } from "./AIControls.tsx";
import { modelEfforts } from "../shared/ai.ts";
import { defaultGuidePresets, type GuidePreset } from "../shared/guide.ts";

export function GuidePromptPreview({ preset }: { preset: GuidePreset }) {
  const [open, setOpen] = useState(false), [preview, setPreview] = useState<{ system: string; stages: Record<string, string>; settings: unknown; evidence: string }>(), [error, setError] = useState("");
  useEffect(() => { if (!open) return; let live = true; setError(""); api<typeof preview>("/ai/guide-preview", { method: "POST", body: JSON.stringify(preset) }).then(value => { if (live) setPreview(value); }).catch(e => { if (live) setError(e.message); }); return () => { live = false; }; }, [open, JSON.stringify(preset)]);
  return <details className="guide-prompt-preview" onToggle={e => setOpen(e.currentTarget.open)}><summary>实际提示词与有效配置</summary>{error && <p role="alert">{error}</p>}{preview && <><h4>系统要求</h4><pre>{preview.system}</pre><h4>阶段任务</h4>{Object.entries(preview.stages).map(([key, text]) => <p key={key}>{text}</p>)}<h4>本次配置</h4><pre>{JSON.stringify(preview.settings, null, 2)}</pre><p>{preview.evidence}</p></>}</details>;
}
export function GuidePresetEditor({ r }: { r: Reader }) {
  const [presets, setPresets] = useState<GuidePreset[]>([]), [draft, setDraft] = useState<GuidePreset>(), [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const load = async () => { const items = await api<GuidePreset[]>("/ai/guide-presets"); setPresets(items); return items; };
  useEffect(() => { void load().then(items => setDraft(structuredClone(items[0]))).catch(e => setMessage(e.message)); }, []);
  const action = async (fn: () => Promise<GuidePreset | void>, success: string) => { setBusy(true); setMessage(""); try { const result = await fn(); const items = await load(); setDraft(structuredClone(result || items[0])); setMessage(success); } catch (e) { setMessage((e as Error).message); } finally { setBusy(false); } };
  if (!draft) return <p className="ai-center-section">{message || "正在读取学习预设…"}</p>;
  const patch = (value: Partial<GuidePreset>) => { setDraft({ ...draft, ...value }); setMessage(""); };
  const model = selectedModel(r.models, draft.settings, r.ai.config?.preferences.defaultConnectionId);
  return <div className="ai-center-columns"><aside className="ai-connection-nav">{presets.map(p => <button key={p.id} disabled={busy} aria-current={draft.id === p.id ? "true" : undefined} onClick={() => { setDraft(structuredClone(p)); setMessage(""); }}><strong>{p.name}</strong><small>{p.description}</small></button>)}<button disabled={busy} onClick={() => setDraft({ ...structuredClone(defaultGuidePresets[0]), id: "", name: "我的学习预设", description: "", builtin: false })}>＋ 新建学习预设</button></aside><section className="ai-connection-editor guide-preset-editor"><h3>学习预设</h3><p className="muted">决定总览与后续学习的目标、详略和阅读方式。保存后用于新生成的总览，已有对话保留原背景。</p><fieldset disabled={busy}>
    <label className="ai-field">名称<input value={draft.name} onChange={e => patch({ name: e.target.value })} /></label>
    <label className="ai-field">简介<input value={draft.description} onChange={e => patch({ description: e.target.value })} /></label>
    <label className="ai-field">教学指令<textarea rows={7} value={draft.prompt} onChange={e => patch({ prompt: e.target.value })} /></label>
    <label className="ai-field">表达风格<textarea rows={3} value={draft.style} onChange={e => patch({ style: e.target.value })} /></label>
    <div className="ai-field">默认模型<ModelSelect models={r.models} value={draft.settings} ai={r.ai} onChange={v => patch({ settings: { ...draft.settings, ...v } })} /><button onClick={() => patch({ settings: { ...draft.settings, connectionId: undefined, model: undefined, reasoningEffort: undefined } })}>沿用总览当前模型</button></div>
    <label className="ai-field">思考强度<select value={draft.settings.reasoningEffort || ""} onChange={e => patch({ settings: { ...draft.settings, reasoningEffort: e.target.value || undefined } })}><option value="">模型默认</option>{modelEfforts(model).map(e => <option key={e} value={e}>{effortLabel(e)}</option>)}</select></label>
    <label className="ai-field">联网<select value={draft.settings.webSearch === undefined ? "inherit" : String(draft.settings.webSearch)} onChange={e => patch({ settings: { ...draft.settings, webSearch: e.target.value === "inherit" ? undefined : e.target.value === "true" } })}><option value="inherit">沿用总览当前选择</option><option value="true">联网补充</option><option value="false">仅所选资料</option></select></label>
    <label className="ai-field">阅读深度<select value={draft.depth} onChange={e => patch({ depth: e.target.value as GuidePreset["depth"] })}><option value="targeted">通读正文，重点看图</option><option value="thorough">通读正文，细读图表</option></select></label>
    <label className="ai-field">图像策略<select value={draft.images} onChange={e => patch({ images: e.target.value as GuidePreset["images"] })}><option value="auto">自动选取图表、公式和扫描页</option><option value="all">每页附图（用量较高）</option><option value="text">仅文字</option></select></label>
    <LimitField label="并行分析任务" value={draft.parallel} onChange={parallel => patch({ parallel })} />
    <GuidePromptPreview preset={draft} />
    <div className="ai-actions"><button className="primary" disabled={!draft.name.trim() || !draft.prompt.trim()} onClick={() => void action(() => api<GuidePreset>(draft.id ? `/ai/guide-presets/${draft.id}` : "/ai/guide-presets", { method: draft.id ? "PUT" : "POST", body: JSON.stringify(draft) }), "学习预设已保存")}>保存预设</button><button onClick={() => setDraft({ ...structuredClone(draft), id: "", name: `${draft.name}副本`, builtin: false })}>复制为新预设</button>{draft.builtin && <button onClick={() => void action(() => api<GuidePreset>(`/ai/guide-presets/${draft.id}/reset`, { method: "POST" }), "已恢复默认预设")}>恢复默认</button>}{draft.id && !draft.builtin && <button className="danger" onClick={() => void action(async () => { await api(`/ai/guide-presets/${draft.id}`, { method: "DELETE" }); }, "已删除预设，历史背景保留")}>删除预设</button>}</div>
    </fieldset>{message && <p role="status">{message}</p>}</section></div>;
}
