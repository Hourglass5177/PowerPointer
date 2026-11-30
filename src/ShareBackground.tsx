import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Turn } from "../shared/types.ts";
import { api } from "./api.ts";

export function ShareBackground({ turn, kind }: { turn: Turn; kind: "turn" | "readingTurn" }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState(false);
  return <>
    <button disabled={turn.state !== "completed"} onClick={() => { setText(turn.answer); setError(""); setSaved(false); dialog.current?.showModal(); }}>归纳到课件背景</button>
    {createPortal(<dialog className="background-editor" ref={dialog} onCancel={e => { if (busy) e.preventDefault(); }}>
      <form onSubmit={async e => {
        e.preventDefault(); setBusy(true); setError("");
        try { await api("/learning/background", { method: "POST", body: JSON.stringify({ turnId: turn.id, kind, text }) }); setSaved(true); }
        catch (e) { setError((e as Error).message); }
        finally { setBusy(false); }
      }}><h2>{saved ? "已更新课件背景" : "归纳到课件背景"}</h2>
        {saved ? <p>之后的新对话将继承这些结论。</p> : <><p>编辑要共享的结论，保存后用于新对话。</p><textarea aria-label="共享结论" value={text} disabled={busy} onChange={e => setText(e.target.value)} /></>}
        {error && <p className="turn-error" role="alert">{error}</p>}
        <div className="page-actions"><button type="button" disabled={busy} onClick={() => dialog.current?.close()}>{saved ? "完成" : "取消"}</button>{!saved && <button className="primary" disabled={busy || !text.trim()} type="submit">{busy ? "保存中…" : "保存"}</button>}</div>
      </form>
    </dialog>, document.body)}
  </>;
}
