import { useLayoutEffect, useRef, type ReactNode, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { normalizedRect } from "../shared/geometry.ts";
import type { Rect } from "../shared/types.ts";
import { selectedOrBlock } from "./selection.ts";
import type { Reader } from "./useReader.ts";

function boxText(root: HTMLElement, box: Rect) {
  const hit = (r: DOMRect) =>
    r.width && r.height && r.right > box[0] && r.left < box[2] && r.bottom > box[1] && r.top < box[3];
  let origin: Element | undefined;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT;
    if (node.matches("button,.katex-mathml,summary,input,textarea,select,[data-no-pick]"))
      return NodeFilter.FILTER_REJECT;
    // Keep offscreen note sections lazy, including long chapters with many formulas.
    if (node.hasAttribute("data-study-section") && !hit(node.getBoundingClientRect()))
      return NodeFilter.FILTER_REJECT;
    if (node.matches("img[data-note-image]") && hit(node.getBoundingClientRect())) origin = node;
    return NodeFilter.FILTER_SKIP;
  });
  const range = document.createRange(),
    math = new Set<Element>();
  let out = "",
    last: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement!;
    range.selectNodeContents(node);
    if (!hit(range.getBoundingClientRect())) continue;
    const formula = parent.closest(".katex");
    if (formula && math.has(formula)) continue;
    let text = "";
    if (formula) {
      math.add(formula);
      text = formula.querySelector("annotation")?.textContent || formula.textContent || "";
    } else {
      const body = node.textContent || "";
      const rect = range.getBoundingClientRect();
      if (rect.left >= box[0] && rect.right <= box[2] && rect.top >= box[1] && rect.bottom <= box[3])
        text = body;
      else
        for (let i = 0; i < body.length; ) {
          const n = body.codePointAt(i)! > 65535 ? 2 : 1;
          range.setStart(node, i);
          range.setEnd(node, i + n);
          if (hit(range.getBoundingClientRect())) text += body.slice(i, i + n);
          i += n;
        }
    }
    const block = parent.closest("p,li,th,td,h1,h2,h3,h4,tr,pre,blockquote");
    if (text) {
      origin ??= parent;
      out += (last !== block ? "\n" : "") + text;
      last = block;
    }
  }
  return { text: out.trim(), origin };
}

export function SelectableArticle({
  className,
  mode,
  show,
  children,
}: {
  className: string;
  mode: Reader["pointerMode"];
  show: (text: string, x: number, y: number, origin: Element, box?: Rect) => void;
  children: ReactNode;
}) {
  const drag = useRef<number[] | null>(null),
    marker = useRef<HTMLDivElement>(null);
  const clear = () => {
    drag.current = null;
    if (marker.current) marker.current.hidden = true;
  };
  useLayoutEffect(() => {
    clear();
  }, [mode]);
  const box = (e: PointerEvent) => normalizedRect(drag.current as [number, number], [e.clientX, e.clientY]);
  return (
    <div
      className={className + " selectable-article"}
      data-mode={mode}
      onContextMenu={(e) => {
        if (mode === "none" || (e.target as Element).closest("input,textarea,select,[data-no-pick]")) return;
        const value = selectedOrBlock(e, e.currentTarget);
        if (value) {
          e.preventDefault();
          show(value, e.clientX, e.clientY, e.target as Element);
        }
      }}
      onPointerDown={(e) => {
        if (
          mode !== "box" ||
          e.button !== 0 ||
          (e.target as Element).closest("button,a,summary,input,textarea,select,[data-no-pick]")
        )
          return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = [e.clientX, e.clientY];
      }}
      onPointerMove={(e) => {
        if (!drag.current || !marker.current) return;
        const [x, y, right, bottom] = box(e);
        marker.current.hidden = false;
        Object.assign(marker.current.style, {
          left: x + "px",
          top: y + "px",
          width: right - x + "px",
          height: bottom - y + "px",
        });
      }}
      onPointerCancel={clear}
      onLostPointerCapture={clear}
      onPointerUp={(e) => {
        if (drag.current) {
          const bounds = box(e);
          clear();
          if (bounds[2] - bounds[0] > 5 && bounds[3] - bounds[1] > 5) {
            const { text, origin } = boxText(e.currentTarget, bounds);
            if (origin) show(text, e.clientX, e.clientY, origin, bounds);
          }
        } else if (
          mode === "read" &&
          e.button === 0 &&
          !(e.target as Element).closest("input,textarea,select,[data-no-pick]")
        ) {
          const selection = window.getSelection();
          if (
            selection?.rangeCount &&
            selection?.anchorNode &&
            selection.focusNode &&
            e.currentTarget.contains(selection.anchorNode) &&
            e.currentTarget.contains(selection.focusNode)
          )
            show(
              selection.toString(),
              e.clientX,
              e.clientY,
              selection.getRangeAt(0).startContainer.parentElement || e.currentTarget,
            );
        }
      }}
    >
      {mode === "box" &&
        createPortal(<div hidden ref={marker} className="article-box selection-box" />, document.body)}
      {children}
    </div>
  );
}
