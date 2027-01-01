import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

/** Follow changes in rendered height, including late images, math and line wraps. */
export function ReadingScroll({ children, latest }: { children: ReactNode; latest: RefObject<() => void> }) {
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroll.current!;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let follow = true, frame = 0, last = 0, target = 0;
    const bottom = () => el.scrollHeight - el.clientHeight;
    const jump = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      follow = true;
      el.scrollTop = target = bottom();
      last = el.scrollTop;
    };
    const onScroll = () => {
      // Ignore our own frames. Even a small upward scroll should let the reader pause.
      if (el.scrollTop === last) return;
      follow = bottom() - el.scrollTop <= 2;
      last = el.scrollTop;
      if (!follow) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };
    let time = 0;
    const advance = (now: number) => {
      frame = 0;
      if (!follow) return;
      if (el.scrollTop < last && bottom() - el.scrollTop > 2) return onScroll();
      const gap = target - el.scrollTop;
      if (gap <= 2 || reduced.matches) return jump();
      const step = 1 - Math.exp(-Math.max(1, now - time) / 36);
      time = now;
      el.scrollTop += Math.max(1, gap * step);
      last = el.scrollTop;
      frame = requestAnimationFrame(advance);
    };
    const observer = new ResizeObserver(() => {
      if (!follow || !el.clientHeight) return;
      target = bottom();
      const gap = target - el.scrollTop;
      if (gap <= 2 || gap > el.clientHeight || reduced.matches) return jump();
      if (!frame) {
        time = performance.now();
        frame = requestAnimationFrame(advance);
      }
    });
    latest.current = jump;
    jump();
    observer.observe(el);
    observer.observe(content.current!);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      latest.current = () => {};
      cancelAnimationFrame(frame);
      observer.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, [latest]);
  return (
    <div ref={scroll} className="reading-scroll">
      <div ref={content} className="reading-content">{children}</div>
    </div>
  );
}
