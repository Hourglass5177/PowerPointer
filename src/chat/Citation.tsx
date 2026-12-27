import {
  createContext, useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { Source, Rect } from "../../shared/types.ts";
import { renderUrl } from "../api.ts";
export const InspectSource=createContext<((source:Source,anchor:HTMLButtonElement)=>void)|null>(null);
export function Citation({
  source: initialSource,
  sources,
  children,
  navigate,
}: {
  source: Source;
  sources?: Source[];
  children?: ReactNode;
  navigate: (n: number, documentId?: string, rect?: Rect, rects?: Rect[]) => void;
}) {
  const inspect=useContext(InspectSource);
  const [selectedPage, setSelectedPage] = useState(initialSource.page);
  const source = sources?.find(s => s.page === selectedPage) || initialSource;
  const [open, setOpen] = useState(false),
    [position, setPosition] = useState({ left: 0, top: 0 });
  const ref = useRef<HTMLButtonElement>(null),
    previewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (e: Event) => {
      if (
        e.target instanceof Node &&
        !ref.current?.contains(e.target) &&
        !previewRef.current?.contains(e.target)
      )
        setOpen(false);
    };
    const close = (e: Event) => {
      if (
        e.type === "keydown" &&
        document.querySelector('[aria-modal="true"],.pointer-menu')
      )
        return;
      if (
        e.type === "keydown" &&
        ((e as KeyboardEvent).isComposing || e.defaultPrevented)
      )
        return;
      if (e.type !== "keydown" || (e as KeyboardEvent).key === "Escape") {
        if (e.type === "keydown") {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
        setOpen(false);
      }
    };
    window.addEventListener("resize", close);
    window.addEventListener("keydown", close, true);
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("focusin", closeOutside);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", close, true);
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("focusin", closeOutside);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    setPosition({
      left: Math.max(8, Math.min(window.innerWidth - 316, rect.left)),
      top: Math.max(8, Math.min(window.innerHeight - 330, rect.bottom + 6)),
    });
  }, [open]);
  return (
    <>
      <button
        ref={ref}
        className="citation-v2"
        aria-label={sources ? `查看 ${initialSource.documentName || "课件"} 来源，共 ${sources.length} 页` : `查看第 ${source.page} 页来源`}
        aria-expanded={open}
        title={inspect ? [source.documentName,"第 "+source.page+" 页",source.text?.slice(0,320)].filter(Boolean).join("\n") : undefined}
        onClick={event => inspect ? inspect(source,event.currentTarget) : setOpen((value) => !value)}
      >
        {sources ? children : source.deleted
          ? "来源已删除"
          : children ||
            `${source.documentName ? source.documentName + " · " : ""}第 ${source.page} 页`}
      </button>
      {open &&
        createPortal(
          <div
            ref={previewRef}
            className="citation-preview"
            role="region"
            aria-label={`第 ${source.page} 页来源预览`}
            style={position}
          >
            <div className="citation-preview-head">
              <strong>
                {source.documentName} · 第 {source.page} 页
                {source.deleted ? " · 来源已删除" : ""}
              </strong>
              <button aria-label="关闭来源预览" onClick={() => setOpen(false)}>
                ×
              </button>
            </div>
            {sources && sources.length > 1 && (
              <label className="source-page-picker">
                来源页码
                <select aria-label="选择来源页码" value={source.page} onChange={e => setSelectedPage(Number(e.target.value))}>
                  {sources.map(s => <option key={s.page} value={s.page}>第 {s.page} 页</option>)}
                </select>
              </label>
            )}
            {!source.deleted && (
              <img
                src={renderUrl(
                  source.documentId,
                  source.page,
                  0,
                  undefined,
                  true,
                )}
                alt={`第 ${source.page} 页缩略图`}
              />
            )}
            <div className="source-excerpt-label">来源上下文</div>
            <p>{source.text || "本页没有可检索文字，请查看页面图像。"}</p>
            <button
              className="source-open"
              disabled={source.deleted}
              onClick={() => {
                setOpen(false);
                navigate(source.page, source.documentId, source.rect, source.rects);
              }}
            >
              {source.deleted ? "原始来源已删除" : "在课件中查看"}
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}
