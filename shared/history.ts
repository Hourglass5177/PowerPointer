import type { Conversation } from "./types.ts";

export type HistoryDocument = { id: string; name: string; page?: number };
export type HistoryEntry = Conversation & {
  documents?: HistoryDocument[];
  turnCount?: number;
  matchText?: string;
};

export function historyDocuments(entry: HistoryEntry, docs: { id: string; name: string }[]) {
  if (entry.documents?.length) return entry.documents;
  const name = docs.find((d) => d.id === entry.documentId)?.name || entry.documentName;
  return [{ id: entry.documentId, name: name || "未命名课件" } as HistoryDocument];
}

export const historyPage = (page?: number) => (page && page > 0 ? `第 ${page} 页` : "");
