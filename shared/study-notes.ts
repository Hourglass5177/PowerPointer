import type { AISettings, LearningNote } from "./types.ts";

export type StudyScope = { documentId: string; courseId?: string };
export type StudySource = { title: string; current: boolean };
export type StudyOrigin = StudySource & { mode: "fork" | "history" };
export function studyKey(s: StudyScope) {
  return (s.courseId || "file") + ":" + s.documentId;
}
export type StudyClip = Pick<LearningNote, "id" | "text" | "title" | "sources" | "anchor">;
export interface StudyContent {
  title: string;
  text: string;
  pages: number[];
}
export interface StudyPart extends StudyContent {
  id: string;
  version: string;
  clips: StudyClip[];
  savedAt: number;
  edited: boolean;
}
export interface Proposal {
  outdated?: boolean;
  id: string;
  version: string;
  suggested: StudyContent;
  merged: StudyContent;
  conflict: boolean;
}
export interface StudyVersion {
  id: string;
  label: string;
  savedAt: number;
  changed: string[];
  sections: Record<string, string>;
  request?: string;
}
export interface StudyArchive {
  id: string;
  savedAt: number;
  count: number;
  request: string;
}
export interface ExamHit {
  topic: string;
  papers: number;
  sources: { documentId: string; page: number; question: string; task?: string }[];
}
export interface StudyExams {
  revision: string;
  papers: number;
  questions: number;
  sections: Record<string, ExamHit[]>;
}
export interface StudyProgress {
  accepted?: number;
  examPapers?: number;
  examTopics?: number;
  examPagesRead?: number;
  live?: StudyLive;
  origin?: StudyOrigin;
  id: string;
  state: "working" | "paused" | "failed" | "review" | "partial";
  message: string;
  elapsed: number;
  started?: number;
  completed: number;
  total: number;
  sections: number;
  tokens?: number;
  missing: number[];
  updating: boolean;
}
export interface StudyLive {
  pages: number[];
  images?: number[];
  characters?: number;
  heading?: string;
  drafted?: number;
  tokens?: number;
  cached?: number;
  sentAt?: number;
}
export interface StudyView {
  examUse?: { papers: number; pages: number; topics?: number };
  snapshot?: string;
  archives?: StudyArchive[];
  useExams?: boolean;
  origin?: StudyOrigin;
  parts: StudyPart[];
  progress?: StudyProgress;
  proposals: Proposal[];
  preview: StudyContent[];
  settings?: AISettings;
  request?: string;
  missing: number[];
  tokens?: number;
  elapsed?: number;
}

export const clipToken = (id: string) => "⟦摘录·" + id + "⟧";
export const clipPattern = /⟦摘录·([a-f0-9-]+)⟧/g;

export function pageRanges(pages: number[]) {
  const groups: number[][] = [];
  for (const p of [...new Set(pages)].sort((a, b) => a - b)) {
    const last = groups.at(-1);
    if (last && last[1] + 1 === p) last[1] = p;
    else groups.push([p, p]);
  }
  return groups.map(([a, b]) => (a === b ? String(a) : a + "–" + b)).join("、");
}

// Anchor edits to the common AI draft. Ambiguous or overlapping hunks require a decision.
interface Hunk {
  from: number;
  to: number;
  lines: string[];
}
function changes(base: string[], next: string[]): Hunk[] {
  const n = base.length,
    m = next.length;
  if (n * m > 300000) return [{ from: 0, to: n, lines: next }];
  const rows = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      rows[i][j] = base[i] === next[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
  const out: Hunk[] = [];
  let i = 0,
    j = 0;
  while (i < n || j < m) {
    if (i < n && base[i] === next[j]) {
      i++;
      j++;
      continue;
    }
    const h: Hunk = { from: i, to: i, lines: [] };
    while ((i < n || j < m) && base[i] !== next[j]) {
      if (j < m && (i === n || rows[i][j + 1] > rows[i + 1][j])) h.lines.push(next[j++]);
      else i++;
    }
    h.to = i;
    out.push(h);
  }
  return out;
}

export function mergeStudy(base: StudyContent, current: StudyContent, incoming: StudyContent) {
  const title = current.title === base.title ? incoming.title : current.title;
  const lines = base.text.split("\n");
  const mine = changes(lines, current.text.split("\n"));
  const combined = [...mine];
  let conflict = false;
  for (const h of changes(lines, incoming.text.split("\n"))) {
    const overlaps = mine.filter(
      (x) => (x.from < h.to && h.from < x.to) || (x.from === x.to && h.from === h.to && x.from === h.from),
    );
    if (!overlaps.length) combined.push(h);
    else if (
      !overlaps.some((x) => x.from === h.from && x.to === h.to && x.lines.join("\n") === h.lines.join("\n"))
    )
      conflict = true;
  }
  for (const h of combined.sort((a, b) => b.from - a.from || b.to - a.to))
    lines.splice(h.from, h.to - h.from, ...h.lines);
  return { merged: { title, text: lines.join("\n"), pages: incoming.pages }, conflict };
}
