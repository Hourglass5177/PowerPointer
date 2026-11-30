import { effortLabel } from "../shared/ai.ts";
import { ModelExecutionSettings, ApplicationExecutionSettings } from "./AIExecutionSettings.tsx";
import { useEffect, useRef, useState } from "react";
import type { Reader } from "./useReader.ts";
import { api } from "./api.ts";
import { connectionPresets, modelEfforts, profileLabels, type AIConnection, type AssistantProfile, type ConnectionStatus, type CodexDiagnostics, type AIMemory, type AIUsage } from "../shared/ai.ts";
import type { AIModel, AISettings } from "../shared/types.ts";
import { ModelSelect, ProfileButtons, AssistantSelect, selectedModel } from "./AIControls.tsx";
import { AIToolSettings } from "./AIToolSettings.tsx";
import { GuidePresetEditor } from "./GuidePresetEditor.tsx";

const protocols = { codex: "Codex 订阅", openai: "OpenAI Responses", anthropic: "Anthropic Messages", gemini: "Gemini", compatible: "OpenAI 兼容" };
export function AIConnectionCenter({ r, environment, initialTab = "connections" }: { r: Reader; environment?: React.ReactNode; initialTab?: string }) {
  const [tab, setTab] = useState(initialTab), [selected, setSelected] = useState("codex"), [notice, setNotice] = useState("");
  const config = r.ai.config;
  // Selecting remounts the editor, so a result message has to survive the switch from here.
  const select = (id: string, text = "") => { setSelected(id); setNotice(text); };
  return <div className="ai-center">
    <div className="ai-center-intro"><h2>AI 与研究设置</h2><p>选择适合当前问题的模型，把常用方法保存为助手。</p></div>
    <nav className="ai-center-tabs" aria-label="AI 设置分类">{[["connections", "模型连接"], ["assistants", "助手"], ["profiles", "常用配置"], ["guide-presets", "学习预设"], ["memory", "学习背景"], ["usage", "用量"], ["runtime", "运行设置"], ["tools", "工具扩展"], ["environment", "环境"]].map(([id, name]) => <button key={id} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>{name}</button>)}</nav>
    {!config ? <div className="ai-center-empty">{r.ai.error || "正在读取 AI 设置…"}<button onClick={() => void r.ai.refresh()}>重新加载</button></div> : <>
      {tab === "connections" && <div className="ai-center-columns"><aside className="ai-connection-nav" aria-label="模型连接">{config.connections.map(c => <button key={c.id} aria-current={selected === c.id ? "true" : undefined} onClick={() => select(c.id)}><strong>{c.name}</strong><small>{!c.enabled ? "已关闭" : c.protocol === "codex" ? "本机套餐" : c.status === "ready" ? "已连接" : c.status === "error" ? "连接需检查" : "尚未检查"}</small>{config.preferences.defaultConnectionId === c.id && <span className="ai-default-badge">默认</span>}</button>)}<button className="ai-add-connection" onClick={() => select("new")}>＋ 添加连接</button></aside><ConnectionEditor key={selected} r={r} connection={config.connections.find(c => c.id === selected)} notice={notice} onSelected={select} /></div>}
      {tab === "assistants" && <AssistantEditor r={r} />}
      {tab === "profiles" && <ProfilesEditor r={r} />}
      {tab === "guide-presets" && <GuidePresetEditor r={r} />}
      {tab === "memory" && <MemoryEditor r={r} />}
      {tab === "usage" && <UsagePanel />}
      {tab === "runtime" && <ApplicationExecutionSettings />}
      {tab === "tools" && <AIToolSettings r={r} />}
      {tab === "environment" && <div className="ai-center-section">{environment}</div>}
    </>}
  </div>;
}
function ConnectionEditor({ r, connection, notice, onSelected }: { r: Reader; connection?: AIConnection; notice: string; onSelected: (id: string, text?: string) => void }) {
  const [draft, setDraft] = useState<AIConnection>(() => connection ? structuredClone(connection) : { id: "", name: "OpenAI", protocol: "openai", preset: "openai", baseUrl: "https://api.openai.com/v1", enabled: true, models: [], createdAt: "", updatedAt: "" });
  const [key, setKey] = useState(""), [clearKey, setClearKey] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState(notice), [error, setError] = useState(""), [status, setStatus] = useState<ConnectionStatus>(), [newModel, setNewModel] = useState(""), [filter, setFilter] = useState("");
  const cancel = useRef<AbortController | undefined>(undefined);
  const codex = draft.protocol === "codex";
  const failed = (e: Error & { diagnostics?: CodexDiagnostics }) => {
    setError(e.message);
    if (codex) setStatus({ id: "codex", authenticated: false, error: e.message, ...e.diagnostics });
  };
  useEffect(() => {
    if (connection?.id !== "codex") return;
    let stale = false; setBusy(true); cancel.current = new AbortController();
    r.checkAIConnection(false, cancel.current.signal).then(value => { if (!stale) setStatus(value); }).catch(e => { if (!stale) failed(e); }).finally(() => { if (!stale) setBusy(false); });
    return () => { stale = true; cancel.current?.abort(); };
  }, []);
  const patch = (v: Partial<AIConnection>) => setDraft(old => ({ ...old, ...v }));
  const action = async (fn: () => Promise<void>) => { cancel.current = new AbortController(); setBusy(true); setError(""); setMessage(""); try { await fn(); } catch (e) { failed(e as Error); } finally { setBusy(false); } };
  const save = async () => {
    const result = await api<AIConnection>(connection ? `/ai/connections/${connection.id}` : "/ai/connections", { method: connection ? "PUT" : "POST", body: JSON.stringify({ ...draft, apiKey: clearKey ? "" : key || undefined }) });
    setKey(""); setClearKey(false); setDraft(result); await r.ai.refresh(); return result;
  };
  const check = (test = false) => action(async () => {
    const c = await save();
    const result: ConnectionStatus & { models?: AIModel[] } = codex ? await r.checkAIConnection(false, cancel.current?.signal) : await api(`/ai/connections/${c.id}/check`, { method: "POST", signal: cancel.current?.signal, body: JSON.stringify({ model: test ? c.defaultModel || c.models[0]?.model : undefined }) });
    setStatus(result); if (result.models) patch({ models: result.models });
    const text = test ? "模型已返回实际回答，连接可用。" : codex ? result.authenticated ? "已读取本机 Codex 登录状态。" : "请完成官方登录。" : "已获取模型列表。请确认各模型的图像与工具能力。";
    setMessage(text);
    if (!codex) { await r.ai.refresh(); await r.loadModels(); } if (!connection) onSelected(c.id, text);
  });
  const detect = (automatic = false) => action(async () => {
    if (automatic) {
      const saved = await api<AIConnection>("/ai/connections/codex", { method: "PUT", body: JSON.stringify({ ...draft, codexPath: "" }) });
      setDraft(saved);
    }
    const result = await r.checkAIConnection(true, cancel.current?.signal); setStatus(result);
    setMessage(result.authenticated ? "已连接可用的 Codex CLI，模型列表已更新。" : "已找到 Codex CLI，请完成 ChatGPT 登录。");
  });
  const updateModel = (id: string, values: Partial<AIModel>) => patch({ models: draft.models.map(m => m.model === id ? { ...m, ...values } : m) });
  const preset = connectionPresets.find(p => p.id === draft.preset);
  const presetEfforts = (m: AIModel, reasoning: boolean | "unknown"): Partial<AIModel> => reasoning === true && preset?.reasoningEfforts && !modelEfforts(m).length ? { supportedReasoningEfforts: preset.reasoningEfforts.map(reasoningEffort => ({ reasoningEffort, description: "" })), defaultReasoningEffort: preset.defaultReasoningEffort || "" } : {};
  return <section className="ai-connection-editor">
    <div className="ai-section-heading"><div><h3>{connection ? draft.name : "添加模型连接"}</h3><p>{codex ? "自动使用本机 Codex CLI 与已有 ChatGPT 登录。" : "密钥保存在此电脑的当前 Windows 用户下。"}</p></div><label className="ai-toggle"><input type="checkbox" checked={draft.enabled} onChange={e => patch({ enabled: e.target.checked })} />启用</label></div>
    {!codex && !connection && <label className="ai-field">服务预设<select value={draft.preset || "custom"} onChange={e => { const preset = connectionPresets.find(p => p.id === e.target.value)!; patch({ name: preset.name, preset: preset.id, protocol: preset.protocol, baseUrl: preset.baseUrl, models: [], defaultModel: undefined }); }}>{connectionPresets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
    <label className="ai-field">连接名称<input value={draft.name} onChange={e => patch({ name: e.target.value })} /></label>
    {codex ? <>
      <div className="ai-codex-status" aria-live="polite">
        <strong>{busy ? "正在检查连接…" : error ? "连接检查未通过" : status?.authenticated ? `已连接 · ${status.plan || "ChatGPT"}` : "等待 ChatGPT 登录"}</strong>
        {status?.version && <small>{status.version}</small>}
        {status?.authenticated && (status.limits?.length ? status.limits.map(l => <div className="ai-quota" key={l.name}><div><span>{l.name}</span><strong>剩余 {Math.max(0, 100 - l.usedPercent).toFixed(0)}%</strong></div><progress max={100} value={Math.max(0, 100 - l.usedPercent)} />{l.resetsAt && <small>{new Date(l.resetsAt * 1000).toLocaleString()} 重置</small>}</div>) : <p className="muted">{status.limitMessage || "额度信息暂不可用，以服务实际返回为准。"}</p>)}
        {status?.failureStage === "authentication" && <button disabled={busy} onClick={() => void action(async () => { const result = await api("/auth/login", { method: "POST" }); if (result.url) r.setLoginUrl(result.url); else setStatus(await r.checkAIConnection()); })}>通过官方页面登录</button>}
        {r.loginUrl && <a href={r.loginUrl} target="_blank" rel="noopener noreferrer">打开官方授权页面 ↗</a>}
      </div>
      <CodexDetails status={status} />
      <details className="ai-advanced"><summary>本机 CLI 路径</summary>
        <label className="ai-field">Codex 可执行文件<input value={draft.codexPath || ""} onChange={e => patch({ codexPath: e.target.value })} placeholder="留空自动检测" /></label>
        <p className="muted">自动检测会跳过无法启动或不兼容的安装；手动路径不会被自动替换。</p>
        {draft.codexPath && <button disabled={busy} onClick={() => void detect(true)}>恢复自动检测</button>}
        {status?.discoverySource === "environment" && <p className="muted">当前路径由 LECTURE_CODEX_PATH 指定。要恢复自动检测，请移除该环境变量并重启阅读器。</p>}
      </details>
    </> : <>
      <label className="ai-field">API 密钥<input type="password" autoComplete="new-password" value={key} onChange={e => { setKey(e.target.value); setClearKey(false); }} placeholder={draft.hasKey && !clearKey ? "已保存，留空保持现有密钥" : "本地服务可留空"} /></label>
      {draft.hasKey && <button className="ai-text-button" onClick={() => { setClearKey(true); setKey(""); }}>{clearKey ? "保存后清除现有密钥" : "清除已保存的密钥"}</button>}
      <label className="ai-field">服务地址<input value={draft.baseUrl} onChange={e => patch({ baseUrl: e.target.value })} placeholder="https://…/v1" spellCheck={false} /></label>
      <details className="ai-advanced"><summary>接口设置</summary><label className="ai-field">协议<select value={draft.protocol} onChange={e => patch({ protocol: e.target.value as AIConnection["protocol"] })}>{Object.entries(protocols).filter(([id]) => id !== "codex").map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label><p className="muted">地址填写到 API 根路径，应用按协议补上接口路径。</p></details>
    </>}
    {error && <p role="alert" className="turn-error">{error}</p>}{message && <p role="status" className="ai-success">{message}</p>}
    <div className="ai-actions">{busy && <button onClick={() => cancel.current?.abort()}>取消等待</button>}<button className="primary" disabled={busy || !draft.name.trim()} onClick={() => void action(async () => { const c = await save(); setMessage("配置已保存"); if (!connection) onSelected(c.id, "配置已保存"); })}>{busy ? "处理中…" : "保存连接"}</button><button disabled={busy} onClick={() => void check()}>{codex ? "检查登录与额度" : "保存并获取模型"}</button>{codex && <button disabled={busy} onClick={() => void detect()}>重新检测 CLI</button>}{!codex && <button disabled={busy || !draft.models.length} onClick={() => void check(true)}>测试默认模型</button>}</div>
    <div className="ai-model-editor"><div className="ai-section-heading"><h3>模型</h3>{connection && <button disabled={busy || r.ai.config?.preferences.defaultConnectionId === connection.id} onClick={() => void action(async () => { await r.ai.savePreferences({ defaultConnectionId: connection.id }); setMessage("已设为默认连接"); })}>{r.ai.config?.preferences.defaultConnectionId === connection.id ? "默认连接" : "设为默认连接"}</button>}</div>
      {codex ? <div className="ai-catalog-list">{r.models.filter(m => m.connectionId === "codex").map(m => <div key={m.model}><label className="ai-field">{m.model}<input aria-label={`显示名称 ${m.model}`} defaultValue={r.ai.config?.preferences.names[`codex::${m.model}`] || m.displayName} onBlur={e => void r.ai.savePreferences({ names: { ...r.ai.config!.preferences.names, [`codex::${m.model}`]: e.target.value.trim() || m.displayName } }).catch(e => setError(e.message))} /></label><span>{m.inputModalities?.includes("image") ? "文字 · 图像" : "文字"}</span><ModelExecutionSettings model={m} connectionId="codex" protocol="codex" onSaved={r.loadModels} /></div>)}</div> : <>
        <p className="muted">目录未提供能力时需手动确认。仅开启服务实际支持的能力。</p>
        <div className="ai-add-model"><input value={newModel} onChange={e => setNewModel(e.target.value)} aria-label="自定义模型 ID" placeholder="填写模型 ID" /><button disabled={!newModel.trim() || draft.models.some(m => m.model === newModel.trim())} onClick={() => { const id = newModel.trim(); patch({ models: [...draft.models, { model: id, displayName: id, isDefault: !draft.models.length, custom: true, defaultReasoningEffort: "", supportedReasoningEfforts: [], capabilities: { vision: "unknown", tools: "unknown", reasoning: "unknown" } }] }); setNewModel(""); }}>添加</button></div>
        {!!draft.models.length && <><label className="ai-field">默认模型<select value={draft.defaultModel || draft.models[0]?.model || ""} onChange={e => patch({ defaultModel: e.target.value })}>{draft.models.map(m => <option key={m.model} value={m.model}>{m.displayName}</option>)}</select></label>{draft.models.length > 6 && <input aria-label="筛选模型配置" value={filter} onChange={e => setFilter(e.target.value)} placeholder="筛选模型…" />}</>}
        <div className="ai-model-edit-list">{draft.models.filter(m => !filter || `${m.model} ${m.displayName}`.toLowerCase().includes(filter.toLowerCase())).map(m => <details key={m.model} className="ai-model-detail"><summary><strong>{m.displayName}</strong><small>{m.model}</small></summary><label className="ai-field">显示名称<input value={m.displayName} onChange={e => updateModel(m.model, { displayName: e.target.value })} /></label><div className="ai-capability-fields">{([["vision", "图像"], ["tools", "工具调用"], ["reasoning", "推理"]] as const).map(([key, label]) => <label key={key}>{label}<select value={String(m.capabilities?.[key] ?? "unknown")} onChange={e => { const value = e.target.value === "unknown" ? "unknown" : e.target.value === "true"; updateModel(m.model, { ...(key === "reasoning" ? presetEfforts(m, value) : {}), capabilities: { vision: "unknown", tools: "unknown", reasoning: "unknown", ...m.capabilities, [key]: value } }); }}><option value="unknown">待确认</option><option value="true">支持</option><option value="false">不支持</option></select></label>)}</div>{m.capabilities?.reasoning === true && <><label className="ai-field">支持的推理强度（逗号分隔）<input value={m.supportedReasoningEfforts.map(e => e.reasoningEffort).join(",")} onChange={e => updateModel(m.model, { supportedReasoningEfforts: e.target.value.split(",").map(v => ({ reasoningEffort: v.trim(), description: "" })) })} placeholder={`例如 ${preset?.reasoningEfforts?.join(",") || (draft.protocol === "gemini" ? "low,high 或 budget:4096" : draft.protocol === "anthropic" ? "low,medium,high 或 budget:4096" : "low,medium,high")}${preset?.reasoningEfforts ? "；留空使用官方列表" : ""}`} /></label><label className="ai-field">默认推理强度<input placeholder={preset?.defaultReasoningEffort ? `留空使用 ${preset.defaultReasoningEffort}` : "例如 high"} value={m.defaultReasoningEffort} onChange={e => updateModel(m.model, { defaultReasoningEffort: e.target.value })} /></label></>}<ModelExecutionSettings model={r.models.find(x => x.model === m.model && x.connectionId === connection?.id) || m} connectionId={connection?.id || draft.id} protocol={draft.protocol} onSaved={r.loadModels} /><button className="danger" onClick={() => patch({ models: draft.models.filter(x => x.model !== m.model), defaultModel: draft.defaultModel === m.model ? undefined : draft.defaultModel })}>移除此模型</button></details>)}</div>
      </>}
    </div>
    {connection && !codex && <details className="ai-advanced"><summary>删除连接</summary><p>历史对话和研究成果会保留。该连接将不能继续生成。</p><button className="danger" disabled={busy} onClick={() => void action(async () => { await api(`/ai/connections/${connection.id}`, { method: "DELETE" }); await r.ai.refresh(); await r.loadModels(); onSelected("codex"); })}>删除此连接及保存的密钥</button></details>}
  </section>;
}
const discoveryLabels = { manual: "手动指定", environment: "环境变量", path: "系统 PATH", npm: "npm 安装", desktop: "桌面版", windows: "Windows 注册安装", legacy: "本地备用配置" };
const failureLabels = { discovery: "发现路径", startup: "启动进程", compatibility: "配置与协议", authentication: "登录状态", connection: "服务连接" };
function CodexDetails({ status }: { status?: ConnectionStatus }) {
  if (!status?.executablePath && !status?.attempts?.length) return null;
  return <details className="ai-advanced ai-cli-diagnostics"><summary>连接诊断</summary>
    <dl><dt>选择方式</dt><dd>{status.discoveryMode === "manual" ? "手动指定" : "自动检测"}{status.discoverySource && ` · ${discoveryLabels[status.discoverySource]}`}</dd>
      {status.executablePath && <><dt>实际路径</dt><dd><code>{status.executablePath}</code></dd></>}
      {status.failureStage && <><dt>故障阶段</dt><dd>{failureLabels[status.failureStage]}</dd></>}
    </dl>
    {!!status.attempts?.length && <><p>{status.authenticated ? "已跳过以下不可用安装：" : "候选检查结果："}</p><ul>{status.attempts.map((attempt, i) => <li key={i}><strong>{discoveryLabels[attempt.source]}{attempt.version && ` · ${attempt.version}`}</strong><code>{attempt.path}</code><p>{failureLabels[attempt.stage]} · {attempt.message}</p></li>)}</ul></>}
  </details>;
}
function AssistantEditor({ r }: { r: Reader }) {
  const [selected, setSelected] = useState("explain"), [draft, setDraft] = useState<AssistantProfile>(), [error, setError] = useState(""), [busy, setBusy] = useState(false), [saved, setSaved] = useState(false);
  useEffect(() => { if (selected !== "new") setDraft(structuredClone(r.ai.config?.assistants.find(a => a.id === selected))); setSaved(false); }, [selected]);
  if (!draft) return <p className="ai-center-section">正在读取助手…</p>;
  const patch = (value: Partial<AssistantProfile>) => { setDraft({ ...draft, ...value }); setSaved(false); };
  return <div className="ai-center-columns"><aside className="ai-connection-nav">{r.ai.config?.assistants.map(a => <button key={a.id} aria-current={a.id === selected ? "true" : undefined} onClick={() => setSelected(a.id)}><strong>{a.name}</strong><small>{a.description}</small></button>)}<button onClick={() => { setSelected("new"); setDraft({ ...draft, id: "", name: "我的助手", builtin: false }); }}>＋ 新建助手</button></aside><div className="ai-connection-editor"><h3>助手设置</h3><label className="ai-field">名称<input value={draft.name} onChange={e => patch({ name: e.target.value })} /></label><label className="ai-field">简介<input value={draft.description} onChange={e => patch({ description: e.target.value })} /></label><label className="ai-field">工作方法<textarea rows={5} value={draft.prompt} onChange={e => patch({ prompt: e.target.value })} /></label><label className="ai-field">表达风格<textarea rows={2} value={draft.style} onChange={e => patch({ style: e.target.value })} /></label><label className="ai-field">默认模型<ModelSelect models={r.models} value={draft.settings} ai={r.ai} onChange={v => patch({ settings: { ...draft.settings, ...v } })} /></label><label className="ai-field">资料范围<select value={draft.scope} onChange={e => patch({ scope: e.target.value as AssistantProfile["scope"] })}><option value="page">当前页</option><option value="nearby">附近页</option><option value="full">选定课程资料</option></select></label><fieldset className="ai-tool-permissions"><legend>可用工具</legend>{([["course", "查阅课件"], ["notes", "查找与修订笔记"], ["web", "公开网络资料"], ["artifacts", "创建与修订成果"]] as const).map(([id, label]) => <label key={id}><input type="checkbox" checked={draft.tools.includes(id)} onChange={e => patch({ tools: e.target.checked ? [...draft.tools, id] : draft.tools.filter(t => t !== id) })} />{label}</label>)}</fieldset><p className="muted">网络工具还需要在本次任务开启联网。外部 MCP 工具在“工具扩展”中按助手授权。</p>{error && <p role="alert" className="turn-error">{error}</p>}{saved && <p role="status" className="ai-success">助手已保存</p>}<div className="ai-actions"><button className="primary" disabled={busy || !draft.name.trim()} onClick={() => { setBusy(true); setError(""); api<AssistantProfile>(draft.id ? `/ai/assistants/${draft.id}` : "/ai/assistants", { method: draft.id ? "PUT" : "POST", body: JSON.stringify(draft) }).then(async a => { await r.ai.refresh(); setDraft(a); setSelected(a.id); setSaved(true); }).catch(e => setError(e.message)).finally(() => setBusy(false)); }}>{busy ? "保存中…" : "保存助手"}</button>{!draft.builtin && draft.id && <button className="danger" onClick={() => { setBusy(true); api(`/ai/assistants/${draft.id}`, { method: "DELETE" }).then(async () => { await r.ai.refresh(); setSelected("explain"); }).catch(e => setError(e.message)).finally(() => setBusy(false)); }}>删除助手</button>}</div></div></div>;
}
function ProfilesEditor({ r }: { r: Reader }) {
  const [profiles, setProfiles] = useState(r.ai.config!.preferences.profiles), [message, setMessage] = useState("");
  return <div className="ai-center-section"><h3>常用工作方式</h3><p className="muted">分别指定模型和参数，问答或研究时一键使用。</p>{(Object.entries(profileLabels) as [keyof typeof profileLabels, string][]).map(([id, title]) => <div className="ai-profile-card" key={id}><h4>{title}</h4><ModelSelect models={r.models} value={profiles[id]} ai={r.ai} onChange={value => setProfiles(p => ({ ...p, [id]: { ...p[id], ...value } }))} /><AssistantSelect ai={r.ai} value={profiles[id]} onChange={value => setProfiles(p => ({ ...p, [id]: { ...p[id], ...value } }))} /><label className="ai-field">思考强度<select value={profiles[id].reasoningEffort || ""} onChange={e => setProfiles(p => ({ ...p, [id]: { ...p[id], reasoningEffort: e.target.value || undefined } }))}><option value="">模型默认</option>{modelEfforts(selectedModel(r.models, profiles[id], r.ai.config?.preferences.defaultConnectionId)).map(e => <option key={e} value={e}>{effortLabel(e)}</option>)}</select></label><label className="ai-toggle"><input type="checkbox" checked={profiles[id].agentTools !== false} onChange={e => setProfiles(p => ({ ...p, [id]: { ...p[id], agentTools: e.target.checked } }))} />允许助手调用工具</label><label className="ai-toggle"><input type="checkbox" checked={!!profiles[id].textOnly} onChange={e => setProfiles(p => ({ ...p, [id]: { ...p[id], textOnly: e.target.checked } }))} />仅使用文字</label><label className="ai-toggle"><input type="checkbox" checked={!!profiles[id].webSearch} onChange={e => setProfiles(p => ({ ...p, [id]: { ...p[id], webSearch: e.target.checked } }))} />联网查阅</label></div>)}<button className="primary" onClick={() => void r.ai.savePreferences({ profiles }).then(() => setMessage("常用配置已保存")).catch(e => setMessage(e.message))}>保存配置</button>{message && <p role="status">{message}</p>}</div>;
}
function MemoryEditor({ r }: { r: Reader }) {
  const [items, setItems] = useState<AIMemory[]>([]), [draft, setDraft] = useState<Partial<AIMemory>>({ kind: "preference", title: "", text: "", courseId: r.courseId || undefined }), [error, setError] = useState("");
  const load = () => api<AIMemory[]>(`/ai/memories${r.courseId ? `?courseId=${r.courseId}` : ""}`).then(setItems).catch(e => setError(e.message));
  useEffect(() => { void load(); }, [r.courseId]);
  return <div className="ai-center-section"><h3>明确保存的学习背景</h3><p className="muted">这些内容会出现在后续任务的上下文中，随时可以修改或删除。</p><div className="ai-memory-list">{items.map(m => <div key={m.id}><button onClick={() => setDraft(m)}><strong>{m.title}</strong><small>{m.courseId ? "当前课程" : "所有课程"} · {m.text.slice(0, 120)}</small></button><button aria-label={`删除 ${m.title}`} onClick={() => void api(`/ai/memories/${m.id}`, { method: "DELETE" }).then(load).catch(e => setError(e.message))}>删除</button></div>)}</div><label className="ai-field">类型<select value={draft.kind} onChange={e => setDraft({ ...draft, kind: e.target.value as AIMemory["kind"] })}><option value="preference">学习偏好</option><option value="glossary">课程术语</option><option value="goal">研究目标</option></select></label><label className="ai-field">名称<input value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} /></label><label className="ai-field">内容<textarea rows={4} value={draft.text} onChange={e => setDraft({ ...draft, text: e.target.value })} /></label>{r.courseId && <label className="ai-toggle"><input type="checkbox" checked={!!draft.courseId} onChange={e => setDraft({ ...draft, courseId: e.target.checked ? r.courseId : undefined })} />仅用于 {r.course?.name}</label>}{error && <p role="alert" className="turn-error">{error}</p>}<div className="ai-actions"><button className="primary" disabled={!draft.title?.trim() || !draft.text?.trim()} onClick={() => void api(draft.id ? `/ai/memories/${draft.id}` : "/ai/memories", { method: draft.id ? "PUT" : "POST", body: JSON.stringify(draft) }).then(async () => { await load(); setDraft({ kind: "preference", title: "", text: "", courseId: r.courseId || undefined }); }).catch(e => setError(e.message))}>{draft.id ? "保存修改" : "保存学习背景"}</button>{draft.id && <button onClick={() => setDraft({ kind: "preference", title: "", text: "", courseId: r.courseId || undefined })}>取消编辑</button>}</div></div>;
}
function UsagePanel() {
  const [items, setItems] = useState<AIUsage[]>([]), [error, setError] = useState(""), [filter, setFilter] = useState("");
  const load = () => api<AIUsage[]>("/ai/usage").then(setItems).catch(e => setError(e.message));
  useEffect(() => { void load(); }, []);
  return <div className="ai-center-section"><div className="ai-section-heading"><h3>最近用量</h3><button onClick={() => void load()}>刷新</button></div><p className="muted">显示服务实际返回的 Token；未返回时显示“未提供”。未配置可靠单价，不估算费用。可查看全部记录。</p><input aria-label="筛选用量" placeholder="筛选连接、模型或任务…" value={filter} onChange={e => setFilter(e.target.value)} />{error && <p role="alert">{error}</p>}<div className="ai-usage-table"><table><thead><tr><th>模型 / 任务</th><th>Token</th><th>耗时</th><th>状态</th></tr></thead><tbody>{items.filter(u => `${u.connectionId} ${u.model} ${u.taskKind} ${u.taskId || ""}`.includes(filter)).map(u => <tr key={u.id}><td><strong>{u.model}</strong><small>{u.connectionId} · {u.taskKind}</small><small>{new Date(u.createdAt).toLocaleString()}</small></td><td title={u.input === undefined ? "服务未提供" : `输入 ${u.input} / 输出 ${u.output}`}>{u.total ?? "未提供"}</td><td>{(u.durationMs / 1000).toFixed(1)} 秒</td><td>{u.state === "completed" ? "完成" : u.state === "stopped" ? "已停止" : "失败"}{u.error && <small>{u.error}</small>}</td></tr>)}</tbody></table>{!items.length && <p>开始使用模型后，这里会记录实际用量。</p>}</div></div>;
}
// Kept as its own component so connections and permissions share the same settings surface.
