import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { RecentViews } from "./readingCache.ts";

type Position = {
  top: number;
  id: string;
  item: number;
  offset: number;
  end?: string;
};
const recent = new RecentViews<Position>(160);
const offsets = new RecentViews<number>(80);

// Simple scrollers in the excerpt list and editor have no section headings.
export function useScrollOffset<T extends HTMLElement>(key: string, ready = true) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !ready) return;
    const save = () => {
      if (el.clientHeight) offsets.set(key, el.scrollTop);
    };
    let observer: ResizeObserver | undefined;
    const restore = () => {
      if (!el.clientHeight) return;
      el.scrollTop = offsets.get(key) || 0;
      observer?.disconnect();
    };
    if (el.clientHeight) restore();
    else {
      observer = new ResizeObserver(restore);
      observer.observe(el);
    }
    el.addEventListener("scroll", save, { passive: true });
    return () => {
      observer?.disconnect();
      el.removeEventListener("scroll", save);
    };
  }, [key, ready]);
  return ref;
}
function read(key: string) {
  const saved = recent.get(key);
  if (saved) return saved;
  try {
    const p = JSON.parse(localStorage.getItem(key) || "null");
    if (typeof p?.id === "string" && Number.isFinite(p.offset)) return p as Position;
  } catch {}
}
function firstVisible(items: NodeListOf<HTMLElement>, top: number) {
  let lo = 0,
    hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].getBoundingClientRect().bottom > top) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

const blocks =
  ".answer > :is(p,h1,h2,h3,h4,h5,pre,blockquote,table),.answer > :is(ol,ul) > li,.user-message-bubble,.study-clip";
type Options = {
  root: RefObject<HTMLDivElement | null>;
  key: string;
  active: boolean;
  layout?: string | boolean;
  // A conversation follows new messages while visible. On return, only follow
  // the end if it is still the message and length that the reader last saw.
  end?: string;
  onSection?: (id: string) => void;
  onBottom?: (value: boolean) => void;
};
export function useReadingPosition({ root, key, active, layout, end, onSection, onBottom }: Options) {
  const follow = useRef(false);
  const lastEnd = useRef(end);
  const take = useRef<() => void>(() => {});
  const jump = useRef<(id: string) => void>(() => {});
  const capture = useCallback(() => take.current(), []);
  const goToSection = useCallback((id: string) => jump.current(id), []);
  const latest = useCallback(() => {
    const el = root.current;
    if (!el?.clientHeight) return;
    follow.current = true;
    el.scrollTop = el.scrollHeight;
    take.current();
  }, [root]);

  useLayoutEffect(() => {
    const el = root.current;
    if (!active || !el) return;
    const chat = end !== undefined;
    lastEnd.current = end;
    let position = read(key);
    follow.current = chat && (!position || position.end === end);
    let timer: number | undefined, restoredTop: number | undefined;
    let previousId = "",
      previousBottom: boolean | undefined;
    const info = (id: string) => {
      if (previousId !== id) onSection?.(id);
      previousId = id;
      if (previousBottom !== follow.current) onBottom?.(follow.current);
      previousBottom = follow.current;
    };
    const save = () => {
      if (position) {
        try {
          localStorage.setItem(key, JSON.stringify(position));
        } catch {}
      }
    };
    const sections = () => el.querySelectorAll<HTMLElement>(chat ? ".chat-turn" : "[data-study-section]");
    const idOf = (node: HTMLElement) => node.dataset.studySection || node.id;
    const section = (id: string) => Array.from(sections()).find((node) => idOf(node) === id);
    const record = (next: Position) => {
      position = next;
      recent.set(key, next);
      info(next.id);
      clearTimeout(timer);
      timer = window.setTimeout(save, 300);
    };
    const remember = () => {
      if (!el.clientHeight || (!chat && position && restoredTop === el.scrollTop)) return;
      const top = el.getBoundingClientRect().top;
      const items = sections();
      const node = items[Math.min(items.length - 1, firstVisible(items, top + 10))];
      if (!node) return;
      const parts = node.querySelectorAll<HTMLElement>(blocks);
      const index = node.getBoundingClientRect().top >= top - 8 ? -1 : firstVisible(parts, top + 6);
      const target = parts[index] || node;
      record({
        id: idOf(node),
        top: el.scrollTop,
        item: target === node ? -1 : index,
        offset: target.getBoundingClientRect().top - top,
        end: follow.current ? lastEnd.current : undefined,
      });
    };
    const restore = () => {
      if (!el.clientHeight) return;
      if (follow.current) el.scrollTop = el.scrollHeight;
      else if (position) {
        const saved = position;
        const node = section(saved.id);
        if (node) {
          const target = saved.item < 0 ? node : node.querySelectorAll<HTMLElement>(blocks)[saved.item] || node;
          const diff = target.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.offset;
          if (Math.abs(diff) > 0.5) el.scrollTop += diff;
        } else el.scrollTop = saved.top || 0;
      } else el.scrollTop = 0;
      restoredTop = el.scrollTop;
      info(position?.id || "");
    };
    const moved = () => {
      if (!el.clientHeight || restoredTop === el.scrollTop) return;
      restoredTop = undefined;
      follow.current = chat && el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      remember();
    };
    take.current = remember;
    // content-visibility:auto gives offscreen sections an estimated height.
    // Lay out the bookmarked section before the browser clamps scrollTop.
    let settle = 0;
    let pending: HTMLElement | undefined;
    const release = () => {
      cancelAnimationFrame(settle);
      pending?.style.removeProperty("content-visibility");
      pending = undefined;
    };
    const reveal = (node: HTMLElement) => {
      release();
      pending = node;
      node.style.contentVisibility = "visible";
      restore();
      settle = requestAnimationFrame(() => {
        settle = requestAnimationFrame(() => {
          release();
          restore();
        });
      });
    };
    if (!chat) {
      jump.current = (id) => {
        const node = section(id);
        if (!node) return;
        // ResizeObserver can run before the scroll event when a new section
        // lays out. It must already have the selected heading as its anchor.
        const offset = (parseFloat(getComputedStyle(el).scrollPaddingTop) || 0) +
          (parseFloat(getComputedStyle(node).scrollMarginTop) || 0);
        const next = { id, item: -1, offset, top: el.scrollTop };
        record(next);
        reveal(node);
        next.top = el.scrollTop;
      };
    }
    const target = !chat && position && section(position.id);
    if (target) reveal(target);
    else restore();
    if (!position) remember();
    const observer = new ResizeObserver(restore);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    el.addEventListener("scroll", moved, { passive: true });
    window.addEventListener("pagehide", save);
    return () => {
      el.removeEventListener("scroll", moved);
      window.removeEventListener("pagehide", save);
      observer.disconnect();
      release();
      clearTimeout(timer);
      save();
      take.current = () => {};
      jump.current = () => {};
    };
  }, [root, key, active, layout, onSection, onBottom]);

  useLayoutEffect(() => {
    lastEnd.current = end;
    if (active && follow.current && end !== undefined) latest();
  }, [active, end, latest]);

  return { capture, latest, goToSection };
}
