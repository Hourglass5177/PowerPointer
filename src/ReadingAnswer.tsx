import {
  createContext, isValidElement, memo, useContext, useLayoutEffect, useMemo, useRef, useState,
  type ComponentProps, type ReactNode,
} from "react";
import katex from "katex";
import type { Components } from "react-markdown";
import { RichAnswer } from "./RichAnswer.tsx";
import { readingBlocks, readingFrames, readingPreview, smallAppend } from "./readingStream.ts";

type Props = Omit<ComponentProps<typeof RichAnswer>, "readingComponents"> & { streaming: boolean };

// A growing list or table is one Markdown block. Typeset each formula only once,
// instead of rebuilding every KaTeX subtree when the last line changes.
const Formula = memo(function Formula({ text, display }: { text: string; display: boolean }) {
  const host = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = host.current!;
    try {
      katex.render(text, el, { displayMode: display, trust: false, throwOnError: false });
    } catch {
      el.textContent = text;
    }
  }, [text, display]);
  return <span ref={host} />;
});

// Animate the trailing text node, never parse Markdown on animation frames.
const Pacing = createContext(false);
const PacedText = memo(function PacedText({ text }: { text: string }) {
  const streaming = useContext(Pacing);
  const [shown, setShown] = useState(streaming ? "" : text);
  const cursor = useRef(shown);
  useLayoutEffect(() => {
    const show = (value: string) => {
      cursor.current = value;
      setShown(value);
    };
    const frames = streaming && readingFrames(cursor.current, text);
    if (!frames) {
      show(text);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const paint = (now: number) => {
      const next = frames(now - start);
      if (next !== cursor.current) show(next);
      if (next !== text) frame = requestAnimationFrame(paint);
    };
    paint(start);
    return () => cancelAnimationFrame(frame);
  }, [text, streaming]);

  return streaming && text.startsWith(shown) ? shown : text;
});

function paceTail(children: ReactNode) {
  if (typeof children === "string") return <PacedText text={children} />;
  if (!Array.isArray(children)) return children;
  const tail = children.at(-1);
  if (typeof tail !== "string" || !tail.trim()) return children;
  return [...children.slice(0, -1), <PacedText key={children.length} text={tail} />];
}

const math = (classes = "") => classes.split(" ").includes("language-math");
const components: Components = {
  p: ({ node, children, ...props }) => <p {...props}>{paceTail(children)}</p>,
  li: ({ node, children, ...props }) => <li {...props}>{paceTail(children)}</li>,
  pre({ node, children, ...props }) {
    return isValidElement<{ className?: string }>(children) && math(children.props.className)
      ? children : <pre {...props}>{children}</pre>;
  },
  code({ node, className = "", children, ...props }) {
    return math(className)
      ? <Formula text={String(children ?? "")} display={!className.includes("math-inline")} />
      : <code className={className} {...props}>{children}</code>;
  },
};

const ReadingBlock = memo(function ReadingBlock({ text, streaming, ...links }: Props) {
  return (
    <Pacing.Provider value={streaming}>
      <RichAnswer text={text} {...links} readingComponents={components} />
    </Pacing.Provider>
  );
});

export const ReadingAnswer = memo(function ReadingAnswer({ text, streaming, ...links }: Props) {
  const previous = useRef(text);
  const animate = streaming && smallAppend(previous.current, text) &&
    !document.hidden && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  useLayoutEffect(() => { previous.current = text; }, [text]);
  const blocks = useMemo(() => readingBlocks(text), [text]);
  return blocks.map((block, index) => {
    const tail = streaming && index === blocks.length - 1;
    return <ReadingBlock key={index} text={tail ? readingPreview(block) : block} streaming={tail && animate} {...links} />;
  });
});
