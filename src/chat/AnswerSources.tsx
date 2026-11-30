import { groupSources } from "../../shared/chat.ts";
import type { Document, Rect, Source } from "../../shared/types.ts";
import { Citation } from "./Citation.tsx";

export function AnswerSources({ sources, documents, navigate }: {
  sources: Source[];
  documents: Pick<Document, "id" | "name">[];
  navigate: (page: number, documentId?: string, rect?: Rect, rects?: Rect[]) => void;
}) {
  const groups = groupSources(sources);
  if (!groups.length) return null;
  return (
    <details className="answer-sources">
      <summary>来源 <span>{groups.length} 份资料</span></summary>
      <ul>
        {groups.map(group => {
          const name = group.documentName || documents.find(d => d.id === group.documentId)?.name || "课件";
          const pages = group.sources.map(s => ({ ...s, documentName: name }));
          return (
            <li key={group.documentId}>
              <Citation source={pages[0]} sources={pages} navigate={navigate}>
                <span className="answer-source-name" title={name}>{name}</span>{" "}
                <span className="answer-source-pages">{group.pages}</span>
                {group.deleted && <span className="answer-source-deleted">来源已删除</span>}
              </Citation>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
