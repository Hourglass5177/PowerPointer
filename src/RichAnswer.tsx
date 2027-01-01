import { createContext, memo, useContext, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { answerMarkdown } from "../shared/markdown.ts";
import type { Source, Rect } from "../shared/types.ts";
import { Citation } from "./chat/Citation.tsx";
interface BodyProps {
  text: string;
  readingComponents?: Components;
}
interface AnswerProps extends BodyProps {
  sources?: Map<string, Source>;
  navigate: (page: number, documentId?: string, rect?: Rect, rects?: Rect[]) => void;
}

const safe = (url: string) => (/^https?:\/\//i.test(url) ? url : "");
const Links = createContext<Pick<AnswerProps, "sources" | "navigate"> | null>(null);

// React Markdown mounts each renderer as a component. Keep its type stable across
// live updates so a pointer press and its preview stay attached to the same link.
function AnswerLink({ href, children }: { href?: string; children?: ReactNode }) {
  const { sources, navigate } = useContext(Links)!;
  const source = href?.startsWith("source:")
    ? sources?.get(href.slice(7))
    : undefined;
  return source ? (
    <Citation key={source.id} source={source} navigate={navigate}>
      {children}
    </Citation>
  ) : href && safe(href) ? (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children} ↗
    </a>
  ) : (
    <span className={href?.startsWith("source:") ? "citation-unavailable" : undefined} title={href?.startsWith("source:") ? "来源记录不可用，无法核实此引用" : undefined}>{children}</span>
  );
}

const components = { a: AnswerLink, img: () => null };
const MarkdownBody = memo(function MarkdownBody({ text, readingComponents }: BodyProps) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={readingComponents ? [] : [rehypeKatex]}
      urlTransform={(url) => (url.startsWith("source:") ? url : safe(url))}
      components={readingComponents ? { ...components, ...readingComponents } : components}
    >
      {answerMarkdown(text)}
    </Markdown>
  );
});

export function RichAnswer({ text, sources, navigate, readingComponents }: AnswerProps) {
  return (
    <Links.Provider value={{ sources, navigate }}>
      <MarkdownBody text={text} readingComponents={readingComponents} />
    </Links.Provider>
  );
}
