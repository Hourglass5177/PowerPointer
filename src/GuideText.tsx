import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent } from "react";
import { guideSections, readingBlocks } from "../shared/guide-view.ts";
import { normalizedRect } from "../shared/geometry.ts";
import type { Rect, Source, Turn, KnowledgeRevision } from "../shared/types.ts";
import { selectedOrBlock, requestPointer } from "./selection.ts";
import type { Reader } from "./useReader.ts";
import { RichAnswer } from "./RichAnswer.tsx";

export function sourceMap(revision?: KnowledgeRevision, turn?: Turn) {
  return new Map(
    [
      ...(revision?.frameworkSources || []),
      ...(revision?.pages.flatMap((p) => p.sources) || []),
      ...(revision?.chapters.flatMap((c) => c.sources || []) || []),
      ...(turn?.snapshot.sources || []),
      ...(turn?.toolSources || []),
    ].map((s) => [s.id, s]),
  );
}
const heights = new Map<string, number>();
function rememberHeight(key: string, value: number) {
  if (heights.size > 1200) heights.delete(heights.keys().next().value!);
  heights.set(key, value);
}

// Keep section anchors and measured heights, release distant Markdown and KaTeX trees.
export const Near = memo(function Near({
  anchor,
  estimate,
  children,
  initial = false,
}: {
  anchor: string;
  estimate: number;
  children: ReactNode;
  initial?: boolean;
}) {
  const node = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(initial);
  const [height, setHeight] = useState(() => heights.get(anchor) || estimate);
  useLayoutEffect(() => {
    const el = node.current!,
      root = el.closest(".guide-scroll");
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisible(true);
        else if (!el.contains(document.activeElement) && !el.contains(getSelection()?.anchorNode || null)) {
          const h = el.offsetHeight;
          if (h) {
            rememberHeight(anchor, h);
            setHeight(h);
          }
          setVisible(false);
        }
      },
      { root, rootMargin: "480px 0px" },
    );
    const reveal = () => setVisible(true);
    el.addEventListener("guide:reveal", reveal);
    observer.observe(el);
    return () => {
      observer.disconnect();
      el.removeEventListener("guide:reveal", reveal);
    };
  }, [anchor]);
  return (
    <div className="guide-chunk" ref={node} data-anchor={anchor} style={visible ? undefined : { height }}>
      {visible && children}
    </div>
  );
});

function boxText(root: HTMLElement, box: Rect) {
  const hit = (r: DOMRect) =>
    r.width && r.height && r.right > box[0] && r.left < box[2] && r.bottom > box[1] && r.top < box[3];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange(),
    math = new Set<Element>();
  let out = "",
    last: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement!;
    if (parent.closest("button,.katex-mathml,summary")) continue;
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
      if (rect.left >= box[0] && rect.right <= box[2] && rect.top >= box[1] && rect.bottom <= box[3]) text = body;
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
      out += (last !== block ? "\n" : "") + text;
      last = block;
    }
  }
  return out.trim();
}
type TextProps = {
  id: string;
  revision?: KnowledgeRevision;
  turn?: Turn;
  reader: Reader;
  attach: (text: string, revisionId?: string) => void;
};
const Rendered = memo(
  function Rendered({
    text,
    sources,
    navigate,
  }: {
    text: string;
    sources: Map<string, Source>;
    navigate: Reader["navigateSource"];
  }) {
    return <RichAnswer text={text} sources={sources} navigate={navigate} />;
  },
  (a, b) => a.text === b.text && a.sources === b.sources,
);

function Fold({ name, children }: { name: string; children: ReactNode }) {
  const [open, toggle] = useState(() => localStorage.getItem(name) === "1");
  return (
    <details
      className="guide-question-index"
      open={open}
      onToggle={(e) => {
        const value = e.currentTarget.open;
        toggle(value);
        localStorage.setItem(name, value ? "1" : "0");
      }}
    >
      <summary>考题逐题索引 · 查看原题、分值和出处</summary>
      {open && children}
    </details>
  );
}
export function GuideText({ id, revision, turn, reader: r, attach }: TextProps) {
  const text = turn?.answer || revision?.summary || "";
  const parts = useMemo(
    () =>
      guideSections(text).flatMap((p, section) =>
        (p.index ? [p.text] : readingBlocks(p.text)).map((piece, i) => ({
          ...p,
          text: piece,
          anchor: id + "-" + section + (i ? "." + i : ""),
        })),
      ),
    [text, id],
  );
  const map = useMemo(() => sourceMap(revision, turn), [revision, turn?.snapshot.sources, turn?.toolSources]);
  const drag = useRef<number[] | null>(null),
    marker = useRef<HTMLDivElement>(null);
  const show = (text: string, x: number, y: number) => {
    const documentId =
      r.course?.selectedDocumentIds.find((doc) => r.documents.some((d) => d.id === doc)) ||
      turn?.snapshot.documentId ||
      revision?.documentIds[0];
    if (!text.trim() || !documentId) return;
    requestPointer({
      conversationId: turn?.conversationId,
      onReference: () => attach(text, revision?.id),
      selection: {
        id: crypto.randomUUID(),
        kind: "answer",
        documentId,
        documentName: r.course?.name,
        page: 1,
        rotation: 0,
        text,
        turnId: turn?.id,
        guideRevisionId: turn?.snapshot.knowledgeRevisionId || revision?.id,
        guideConversationId: turn?.conversationId,
        guideAnchor: document.elementFromPoint(x,y)?.closest<HTMLElement>("[data-anchor]")?.dataset.anchor,
      },
      position: { x, y: y + 10 },
    });
  };
  const clear = () => {
    drag.current = null;
    if (marker.current) marker.current.hidden = true;
  };
  const box = (e: PointerEvent) => normalizedRect(drag.current as [number, number], [e.clientX, e.clientY]);
  return (
    <div
      className="guide-article answer answer-v2"
      data-mode={r.pointerMode}
      onContextMenu={(e) => {
        if (r.pointerMode === "none") return;
        const value = selectedOrBlock(e, e.currentTarget);
        if (value) {
          e.preventDefault();
          show(value, e.clientX, e.clientY);
        }
      }}
      onPointerDown={(e) => {
        if (!r.boxMode || e.button !== 0 || (e.target as Element).closest("button,a,summary")) return;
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
          if (bounds[2] - bounds[0] > 5 && bounds[3] - bounds[1] > 5)
            show(boxText(e.currentTarget, bounds), e.clientX, e.clientY);
        } else if (r.pointerMode === "read" && e.button === 0) {
          const selection = window.getSelection();
          if (
            selection?.anchorNode &&
            selection.focusNode &&
            e.currentTarget.contains(selection.anchorNode) &&
            e.currentTarget.contains(selection.focusNode)
          )
            show(selection.toString(), e.clientX, e.clientY);
        }
      }}
    >
      <div hidden ref={marker} className="guide-box selection-box" />
      {parts.map((p, i) => {
        const body = <Rendered text={p.text} sources={map} navigate={r.navigateSource} />;
        return (
          <Near
            key={p.anchor}
            anchor={p.anchor}
            estimate={p.index ? 64 : Math.max(60, p.text.length * (turn?.id ? 1.45 : 0.86))}
            initial={!turn && i === 0}
          >
            {p.index ? <Fold name={"guide-fold:" + id}>{body}</Fold> : body}
          </Near>
        );
      })}
    </div>
  );
}

export function jumpTo(root: HTMLElement, anchor: string, offset = 0, search = "") {
  const item = root.querySelector<HTMLElement>('[data-anchor="' + CSS.escape(anchor) + '"]');
  if (!item) return;
  if (search) {
    const all = Array.from(root.querySelectorAll<HTMLElement>("[data-anchor]"));
    for (const part of all)
      if (part.dataset.anchor?.startsWith(anchor + ".")) part.dispatchEvent(new Event("guide:reveal"));
  }
  const place = () => {
    root.scrollTop += item.getBoundingClientRect().top - root.getBoundingClientRect().top - offset;
  };
  place();
  item.dispatchEvent(new Event("guide:reveal"));
  requestAnimationFrame(() => {
    if (!item.isConnected) return;
    place();
    if (!search) return;
    const section = item.querySelector("details");
    if (section) section.open = true;
    requestAnimationFrame(() => {
      const blocks = Array.from(root.querySelectorAll<HTMLElement>("[data-anchor]")).filter(
        (n) => n === item || n.dataset.anchor?.startsWith(anchor + "."),
      );
      const block =
        blocks
          .flatMap((n) => Array.from(n.querySelectorAll<HTMLElement>("p,li,td,h1,h2,h3,h4,pre")))
          .find((n) => n.innerText.toLocaleLowerCase().includes(search.toLocaleLowerCase())) || item;
      root.scrollTop += block.getBoundingClientRect().top - root.getBoundingClientRect().top - 40;
      block.classList.add("guide-located");
      setTimeout(() => block.classList.remove("guide-located"), 2000);
    });
  });
}
// Store the nearest visible paragraph, not a percentage of a document with changing heights.
export function useLocation(key: string, ready: boolean, onSection?: (section: string) => void) {
  const root = useRef<HTMLDivElement>(null),
    latest = useRef(onSection);
  latest.current = onSection;
  useLayoutEffect(() => {
    const el = root.current;
    if (!ready || !el) return;
    const name = "guide-location:" + key;
    let frame = 0,
      timer = 0,
      position = "",
      previous = "";
    const save = () => {
      if (position) localStorage.setItem(name, position);
    };
    const track = () => {
      frame = 0;
      if (!el.clientHeight) return;
      const top = el.getBoundingClientRect().top;
      const nodes = Array.from(el.querySelectorAll<HTMLElement>("[data-anchor]"));
      const item = nodes.find((n) => n.getBoundingClientRect().bottom > top + 15);
      if (!item) return;
      const anchor = item.dataset.anchor!,
        offset = Math.round(item.getBoundingClientRect().top - top);
      const paragraphs = Array.from(item.querySelectorAll<HTMLElement>("p,li,th,td,h1,h2,h3,h4,pre"));
      const paragraph = paragraphs.findIndex((n) => n.getBoundingClientRect().bottom > top + 15);
      position = JSON.stringify({
        anchor,
        offset,
        paragraph,
        within: paragraph < 0 ? 0 : Math.round(paragraphs[paragraph].getBoundingClientRect().top - top),
      });
      if (previous !== anchor) {
        previous = anchor;
        latest.current?.(anchor.split(".")[0]);
      }
      clearTimeout(timer);
      timer = window.setTimeout(save, 220);
    };
    const scroll = () => {
      if (!frame) frame = requestAnimationFrame(track);
    };
    try {
      const saved = JSON.parse(localStorage.getItem(name) || "null");
      if (saved?.anchor) {
        jumpTo(el, saved.anchor, saved.offset);
        if (saved.paragraph >= 0)
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              if (!el.isConnected) return;
              const part = el.querySelector<HTMLElement>('[data-anchor="' + CSS.escape(saved.anchor) + '"]');
              const p = part?.querySelectorAll<HTMLElement>("p,li,th,td,h1,h2,h3,h4,pre")[saved.paragraph];
              if (p) el.scrollTop += p.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.within;
            }),
          );
      } else el.scrollTop = 0;
    } catch {
      el.scrollTop = 0;
    }
    el.addEventListener("scroll", scroll, { passive: true });
    scroll();
    return () => {
      el.removeEventListener("scroll", scroll);
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      save();
    };
  }, [key, ready]);
  return root;
}
