import { useEffect, useRef, useState } from "react";
import type { ReadingSession, Turn } from "../shared/types.ts";
import type { ReadingWindows } from "./useReadingWindows.ts";
import { Icon } from "./controls.tsx";

// Keep editing local to the composer. Neither typing nor clearing the field needs
// to wait for a parent render, an autosave, or an acknowledgement from the model.
export function ReadingComposer({ session, controller, active, sending, initial, send, stop, notice }: {
  session: ReadingSession;
  controller: ReadingWindows;
  active?: Turn;
  sending: boolean;
  initial: boolean;
  send: (question: string) => boolean;
  stop: () => void;
  notice: string;
}) {
  const { id, draft: saved } = session;
  const key = `pointer-window-draft-${id}`;
  const input = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false), ended = useRef(0);
  const [draft, setDraft] = useState(() => {
    const fallback = initial ? "" : saved;
    try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
  });
  const [error, setError] = useState("");
  const dirty = useRef(draft !== saved);
  const edit = (text: string) => {
    dirty.current = true;
    setDraft(text);
    setError("");
    try { localStorage.setItem(key, text); } catch {}
  };

  useEffect(() => {
    if (sending || composing.current) return;
    if (!dirty.current) {
      setDraft(saved);
      return;
    }
    if (saved === draft) {
      dirty.current = false;
      try { localStorage.removeItem(key); } catch {}
      return;
    }
    // The server already clears a matching draft on send. Only unsaved edits
    // or an earlier partial autosave still need a write after confirmation.
    let live = true;
    const timer = setTimeout(() => {
      void controller.patch(id, { draft }).catch(e => { if (live) setError(e.message); });
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [id, saved, draft, sending]);

  const submit = () => {
    if (active || sending || !controller.connected || composing.current) return;
    const question = input.current?.value.trim();
    if (!question || !send(question)) return;
    edit("");
    input.current?.focus({ preventScroll: true });
  };
  return (
    <div className="reading-composer">
      {(notice || error) && <div role="status">{notice || error}</div>}
      {!controller.connected && <div role="status">连接中断，正在恢复。不会重复发送。</div>}
      <div>
        <textarea
          ref={input}
          aria-label="解释窗追问"
          value={draft}
          placeholder="继续提问…"
          onChange={e => edit(e.target.value)}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={e => {
            composing.current = false;
            ended.current = Date.now();
            edit(e.currentTarget.value);
          }}
          onKeyDown={e => {
            if (e.key !== "Enter" || e.shiftKey || composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            if (!e.repeat && Date.now() - ended.current > 100) submit();
          }}
        />
        {active ? (
          <button key="stop" aria-label="停止解释" onClick={stop}>
            <Icon name="stop" size={16} />
          </button>
        ) : (
          <button key="send" aria-label="发送解释窗问题"
            disabled={!draft.trim() || sending || !controller.connected}
            onMouseDown={e => e.preventDefault()} onClick={submit}>
            <Icon name="send" size={17} />
          </button>
        )}
      </div>
    </div>
  );
}
