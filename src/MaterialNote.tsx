import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { materialPurposeLabels, type MaterialContext } from "../shared/materials.ts";
export function MaterialNote({ context, name, onSave }: { context: MaterialContext; name: string; onSave: () => void }) {
  const [note, setNote] = useState(context.note), [status, setStatus] = useState("");
  const saved = useRef(context.note), pending = useRef(context.note), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const queue = useRef(Promise.resolve());
  const flush = () => {
    clearTimeout(timer.current);
    const value = pending.current;
    queue.current = queue.current.then(async () => {
      if (value === saved.current) return;
      setStatus("保存中…");
      try {
        await api(`/documents/${context.documentId}/context`, { method: "PATCH", body: JSON.stringify({ courseId: context.courseId, note: value }) });
        saved.current = value; setStatus("已保存"); onSave();
      } catch (error) { setStatus(`保存失败：${(error as Error).message}`); }
    });
  };
  useEffect(() => () => { flush(); }, []);
  return <details className="material-note"><summary title={context.reason}>{materialPurposeLabels[context.purpose]} · {note ? "查看备注" : "添加备注"}</summary><p className="muted">{context.reason}</p><textarea aria-label={`资料备注 ${name}`} rows={3} placeholder="例如：期末只考前五章；这份试卷没有标准答案" value={note} onChange={e => { const value = e.target.value; setNote(value); pending.current = value; setStatus("待保存"); clearTimeout(timer.current); timer.current = setTimeout(flush, 700); }} onBlur={flush} /><small role="status">{status || "备注用于本课程的总览与学习背景"}</small>{status.startsWith("保存失败") && <button onClick={flush}>重试保存</button>}</details>;
}
