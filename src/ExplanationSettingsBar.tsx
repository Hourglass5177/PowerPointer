import { Icon } from "./controls.tsx";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { AISettings } from "../shared/types.ts";
import { defaultEffort, effortLabel, modelEfforts, selectedModel } from "../shared/ai.ts";
import { AssistantSelect, ModelList } from "./AIControls.tsx";
import type { Reader } from "./useReader.ts";

export function ExplanationSettingsBar({r, value, onChange, anchor, owner, visible = true, positionKey = "", active = false, disabled = false, layout}: {
  layout?: {left:number;top:number;width:number};
  r: Reader; value: AISettings; onChange: (value: AISettings) => void;
  anchor: RefObject<HTMLElement | null>; owner: string; visible?: boolean; positionKey?: string; active?: boolean; disabled?: boolean;
}) {
  const [menu, setMenu] = useState<"model" | "more" | null>(null);
  const [measuredPosition, setPosition] = useState({left:8, top:8, width:300});
  const position = layout || measuredPosition;
  const root = useRef<HTMLDivElement>(null), modelButton = useRef<HTMLButtonElement>(null), moreButton = useRef<HTMLButtonElement>(null);
  const model = selectedModel(r.models, value, r.ai.config?.preferences.defaultConnectionId);
  const effort = value.reasoningEffort || defaultEffort(model);
  const close = () => { (menu === "model" ? modelButton : moreButton).current?.focus(); setMenu(null); };
  useLayoutEffect(() => {
    if (!visible) { setMenu(null); return; }
    if (layout) return;
    const measure = () => {
      const rect = anchor.current?.getBoundingClientRect(); if (!rect) return;
      const width = Math.min(rect.width, 420, window.innerWidth - 16);
      const next = {left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), top: Math.max(8, rect.top - 46), width};
      setPosition(old => old.left === next.left && old.top === next.top && old.width === next.width ? old : next);
    };
    measure(); const observer = new ResizeObserver(measure); if (anchor.current) observer.observe(anchor.current);
    window.addEventListener("resize", measure); window.addEventListener("scroll", measure, true);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); window.removeEventListener("scroll", measure, true); };
  }, [visible, positionKey, anchor, !!layout]);
  useEffect(() => {
    if (!menu) return;
    if (menu === "more") root.current?.querySelector<HTMLSelectElement>(".explanation-popover select")?.focus();
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setMenu(null); };
    window.addEventListener("pointerdown", outside); return () => window.removeEventListener("pointerdown", outside);
  }, [menu]);
  if (!visible) return null;
  const update = (patch: AISettings) => onChange({...value, ...patch});
  return createPortal(<div ref={root} className="explanation-settings-float" data-explanation-overlay={owner}
    style={{...position, zIndex:owner === "selection" ? 1310 : 615}}
    onKeyDown={e => { if (e.key === "Escape" && menu && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); close(); } }}>
    <div className="explanation-settings-bar" role="toolbar" aria-label="解释 AI 设置" title={active ? "参数调整用于下一次提问" : undefined}>
      <button ref={modelButton} className={`explanation-model ${!model ? "unavailable" : ""}`} aria-label="解释模型" aria-haspopup="dialog" aria-expanded={menu === "model"}
        title={model ? `${model.connectionName || ""} · ${model.displayName}` : "模型不可用，请重新选择"} disabled={disabled}
        onClick={() => setMenu(menu === "model" ? null : "model")}><span>{model?.displayName || value.model || "选择模型"}</span><span aria-hidden="true">⌄</span></button>
      <select aria-label="解释思考强度" title="思考强度" value={effort} disabled={disabled || !modelEfforts(model).length} onChange={e => update({reasoningEffort:e.target.value})}>
        {!effort && <option value="">默认</option>}{modelEfforts(model).map(item => <option key={item} value={item}>{effortLabel(item)}</option>)}
      </select>
      <button className="explanation-web" aria-label="解释联网" aria-pressed={!!value.webSearch} title={value.webSearch ? "联网已开启" : "联网已关闭"} disabled={disabled} onClick={() => update({webSearch:!value.webSearch})}><Icon name="globe" size={16} /></button>
      <button className="explanation-web" aria-label="深度思考" aria-pressed={!!value.deepThinking}
        title={value.deepThinking ? "深度思考已开启 · 接续原对话" : "深度思考已关闭 · 只带选区和附近页，开启后接续原对话"}
        disabled={disabled} onClick={() => update({deepThinking:!value.deepThinking})}><Icon name="brain" size={16} /></button>
      <button ref={moreButton} className="explanation-more" aria-label="更多解释设置" aria-haspopup="dialog" aria-expanded={menu === "more"} disabled={disabled} onClick={() => setMenu(menu === "more" ? null : "more")}>···</button>
    </div>
    {menu && <div className="explanation-popover" role="dialog" aria-label={menu === "model" ? "选择解释模型" : "更多解释设置"}
      style={{width:Math.min(360, window.innerWidth - 16), left:Math.min(0, window.innerWidth - position.left - Math.min(360,window.innerWidth-16) - 8), maxHeight:Math.max(100, window.innerHeight - position.top - 54)}}>
      {menu === "model" ? <ModelList models={r.models} value={value} ai={r.ai} onChange={patch => update(patch)} onDone={close} /> : <>
        <label>助手<AssistantSelect ai={r.ai} value={value} onChange={patch => update(patch)} /></label>
        <label className="explanation-check"><input type="checkbox" checked={!!value.textOnly} onChange={e => update({textOnly:e.target.checked})} />仅使用文字</label>
        <label className="explanation-check"><input type="checkbox" checked={value.agentTools !== false} onChange={e => update({agentTools:e.target.checked})} />允许阅读工具</label>
        {active && <p className="muted">调整用于下一次提问</p>}
      </>}
    </div>}
  </div>, document.body);
}
