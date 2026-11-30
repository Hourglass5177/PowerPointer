import { flushSync } from "react-dom";
import { forwardRef, useEffect, useRef, useState, type InputHTMLAttributes, type TextareaHTMLAttributes } from "react";

// Keep composition and the caret local; persistence and expensive parents update after a pause.
function buffered(tag: "input" | "textarea") {
  return forwardRef<any, any>(function Buffered({ value = "", onChange, onBlur, onKeyDown, onCompositionStart, onCompositionEnd, ...props }, ref) {
    const [text, setText] = useState(String(value));
    const state = useRef({ text: String(value), sent: String(value), dirty: false, composing: false, awaiting: false, ended: 0 });
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
    const callback = useRef(onChange); callback.current = onChange;
    const flush = () => {
      clearTimeout(timer.current);
      const s = state.current;
      if (!s.dirty || s.composing) return;
      s.sent = s.text; s.dirty = false; s.awaiting = true;
      callback.current?.({ target: { value: s.text }, currentTarget: { value: s.text } });
    };
    useEffect(() => {
      const s = state.current;
      if (String(value) === s.sent) s.awaiting = false;
      if (!s.dirty && !s.composing && !s.awaiting) { s.text = String(value); s.sent = String(value); setText(String(value)); }
    }, [value]);
    useEffect(() => {
      const save = () => flush();
      window.addEventListener("pagehide", save);
      document.addEventListener("visibilitychange", save);
      return () => { flush(); clearTimeout(timer.current); window.removeEventListener("pagehide", save); document.removeEventListener("visibilitychange", save); };
    }, []);
    const handlers = useRef({ onBlur, onKeyDown, onCompositionEnd }); handlers.current = { onBlur, onKeyDown, onCompositionEnd };
    const Tag = tag;
    return <Tag {...props} ref={ref} value={text} onChange={(e: any) => {
      state.current.text = e.target.value; state.current.dirty = true; setText(e.target.value);
      clearTimeout(timer.current); if (!state.current.composing) timer.current = setTimeout(flush, 180);
    }} onCompositionStart={(e: any) => { state.current.composing = true; clearTimeout(timer.current); onCompositionStart?.(e); }}
    onCompositionEnd={(e: any) => { state.current.composing = false; state.current.ended = Date.now(); state.current.text = e.currentTarget.value; state.current.dirty = true; setText(e.currentTarget.value); flushSync(flush); handlers.current.onCompositionEnd?.(e); }}
    onBlur={(e: any) => { flushSync(flush); handlers.current.onBlur?.(e); }} onKeyDown={(e: any) => { if (e.key === "Enter" && !e.shiftKey && !state.current.composing && Date.now() - state.current.ended < 100) { e.preventDefault(); return; } if (!state.current.composing && !e.nativeEvent.isComposing && e.keyCode !== 229 && !(e.key === "Enter" && Date.now() - state.current.ended < 100)) { if (e.key === "Enter") flushSync(flush); handlers.current.onKeyDown?.(e); } }} />;
  });
}
export const BufferedTextarea = buffered("textarea") as React.ForwardRefExoticComponent<TextareaHTMLAttributes<HTMLTextAreaElement> & React.RefAttributes<HTMLTextAreaElement>>;
export const BufferedInput = buffered("input") as React.ForwardRefExoticComponent<InputHTMLAttributes<HTMLInputElement> & React.RefAttributes<HTMLInputElement>>;
