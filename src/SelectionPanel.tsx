import { useLayoutEffect, useRef, useState } from "react";
import type { PointerRequest } from "./selection.ts";
import type { Reader } from "./useReader.ts";
import type { ReadingWindows } from "./useReadingWindows.ts";
import { ExplanationSettingsBar } from "./ExplanationSettingsBar.tsx";

export function SelectionPanel({request, r, reading, dismiss, onNote, onReference}: {
  request: PointerRequest; r: Reader; reading: ReadingWindows; dismiss: () => void;
  onNote: () => Promise<unknown>; onReference: () => Promise<unknown>;
}) {
  const root = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null), composing = useRef(false), ended = useRef(0), pending = useRef(false);
  const submission = useRef<{signature:string;id:string} | undefined>(undefined);
  const [prompt, setPrompt] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  const width = Math.min(expanded ? 340 : 240, viewportWidth - 16);
  const left = Math.max(8, Math.min(request.position.x, viewportWidth - width - 8));
  const [position, setPosition] = useState({top:56});
  const resizeInput = () => { const el=input.current; if(el){el.style.height="auto";el.style.height=`${Math.min(el.scrollHeight,84)}px`;} };
  useLayoutEffect(() => {
    const place = () => {
      const rect = root.current?.getBoundingClientRect(); if (!rect) return;
      setViewportWidth(window.innerWidth);
      const next = {top:Math.max(56,Math.min(request.position.y,window.innerHeight-rect.height-8))};
      setPosition(old => old.top === next.top ? old : next);
    };
    place(); const observer = new ResizeObserver(place); if(root.current)observer.observe(root.current);
    window.addEventListener("resize",place);return()=>{observer.disconnect();window.removeEventListener("resize",place);};
  },[request]);
  const explain = async () => {
    if(pending.current || composing.current || !r.requireAI())return;
    const text = input.current?.value || "";
    const signature = JSON.stringify({settings:reading.explanationSettings,prompt:text});
    if (submission.current?.signature !== signature) submission.current = {signature,id:crypto.randomUUID()};
    pending.current=true;setBusy(true);setError("");
    try {await reading.open(request,{settings:reading.explanationSettings,prompt:text,requestId:submission.current.id,onCreated:()=>{window.getSelection()?.removeAllRanges();dismiss();}});}
    catch(e){setError((e as Error).message);}finally{pending.current=false;setBusy(false);}
  };
  const action = async (fn:()=>Promise<unknown>) => { if(pending.current)return;pending.current=true;setBusy(true);setError("");try{await fn();dismiss();}catch(e){setError((e as Error).message);}finally{pending.current=false;setBusy(false);} };
  return <>
    <div ref={root} className="pointer-menu selection-panel" role="dialog" aria-modal="false" aria-label="选区操作" style={{...position,left,width}}
      onTransitionEnd={e=>{if(e.target===e.currentTarget && e.propertyName==="width")resizeInput();}}
      onKeyDown={e=>{if(e.key === "Escape"&&!e.nativeEvent.isComposing){e.preventDefault();e.stopPropagation();dismiss();}}}>
      {request.imageOnly ? <><p>图片或扫描内容请选框</p><button onClick={()=>{r.setPointerMode("box");dismiss();}}>开始选框</button></> : <>
        <button className="pointer-explain" autoFocus disabled={busy} onClick={()=>void explain()}>{busy?"正在打开…":"弹窗解释"}</button>
        <div className="selection-prompt">
          <textarea ref={input} rows={1} value={prompt} aria-label="解释补充要求" placeholder="点击输入文本" disabled={busy} onFocus={()=>setExpanded(true)}
            onChange={e=>{setPrompt(e.target.value);e.target.style.height="auto";e.target.style.height=`${Math.min(e.target.scrollHeight,84)}px`;}}
            onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;ended.current=Date.now();}}
            onKeyDown={e=>{if(e.key === "Enter"&&!e.shiftKey&&!composing.current&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();if(Date.now()-ended.current>=100)void explain();}}} />
          <button aria-label="发送选区解释" title="发送解释（Enter）" disabled={busy} onClick={()=>void explain()}>↑</button>
        </div>
        <div className="selection-secondary"><button disabled={busy} onClick={()=>void action(onReference)}>引用到对话</button><button disabled={busy} onClick={()=>void action(onNote)}>记笔记</button></div>
      </>}
      {error&&<p className="selection-error" role="alert">{error}</p>}
    </div>
    {!request.imageOnly&&<ExplanationSettingsBar r={r} value={reading.explanationSettings} onChange={reading.rememberExplanation} anchor={root} owner="selection" disabled={busy} positionKey={`${left}:${position.top}`} layout={{left,top:Math.max(8,position.top-46),width}} />}
  </>;
}
