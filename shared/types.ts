import type { AIExecutionPolicy, ModelCapacity } from "./ai-policy.ts";
export type Scope = "page" | "nearby" | "full";
export type Rect = [number, number, number, number];
export type TurnState =
  | "preparing"
  | "generating"
  | "completed"
  | "stopped"
  | "paused"
  | "failed"
  | "unknown";
export interface Document {
  id: string;
  name: string;
  pages: number;
  indexedPages: number;
  indexStatus: "indexing" | "ready" | "failed";
  indexError?: string;
  page: number;
  rotation: number;
  zoom: number;
  fitMode?: "page" | "width" | "custom";
  sourceFormat?: import("./formats.ts").DocumentFormat;
  importEngine?: import("./formats.ts").ConversionEngine;
  importNotices?: string[];
  renderVersion?: string;
  createdAt: string;
  hiddenRecent?: boolean;
  openedAt?: string;
}
export type ImportEngine = Exclude<import("./formats.ts").ConversionEngine, "pdf">;
export interface ImportJob {
  id: string;
  name: string;
  hash: string;
  format: import("./formats.ts").DocumentFormat;
  state: "queued" | "processing" | "completed" | "failed" | "cancelled";
  engine?: ImportEngine | "pdf";
  documentId?: string;
  error?: string;
  notices?: string[];
  createdAt: string;
}
export interface Conversation {
  contextVersion?: string;
  kind?: "chat" | "guide";
  guideRevisionId?: string;
  readingSeed?: ReadingSeed;
  id: string;
  documentId: string;
  title: string;
  threadId?: string;
  model?: string;
  createdAt: string;
  resumeError?: string;
  updatedAt?: string;
  pinned?: boolean;
  archived?: boolean;
  titleEdited?: boolean;
  parentConversationId?: string;
  branchTurnId?: string;
  courseId?: string;
  documentName?: string;
  seedContextId?: string;
  connectionId?: string;
  runtimeBindings?: Record<string, { threadId: string; model: string; throughTurnId?: string }>;
}
export type AnswerLength = "short" | "standard" | "detailed";
export interface AIModel {
  model: string;
  displayName: string;
  description?: string;
  isDefault: boolean;
  inputModalities?: string[];
  defaultReasoningEffort: string;
  supportedReasoningEfforts: { reasoningEffort: string; description: string }[];
  connectionId?: string;
  connectionName?: string;
  capabilities?: { vision: boolean | "unknown"; tools: boolean | "unknown"; reasoning: boolean | "unknown" };
  contextWindow?: number;
  capacity?: ModelCapacity;
  execution?: AIExecutionPolicy;
  custom?: boolean;
  favorite?: boolean;
}
export interface ToolActivity {
  id: string;
  kind: "course" | "web" | "notes" | "artifact" | "external";
  title: string;
  detail: string;
  state: "running" | "completed" | "failed";
  durationMs?: number;
  urls?: string[];
  links?: { title: string; url: string }[];
}
export interface QuestionSnapshot {
  guideStyle?: import("./guide-view.ts").GuideStyle;
  guideScope?: string[];
  guideQuote?: string;
  documentId: string;
  conversationId: string;
  page: number;
  rotation: number;
  selectedText: string;
  rect?: Rect;
  scope: Scope;
  extraPages: number[];
  images: string[];
  sources: Source[];
  answerLength?: AnswerLength;
  replyTurnId?: string;
  model?: string;
  reasoningEffort?: string;
  agentTools?: boolean;
  webSearch?: boolean;
  deepThinking?: boolean;
  courseId?: string;
  documentIds?: string[];
  knowledgeRevisionId?: string;
  contextSnapshotId?: string;
  selections?: SelectionRef[];
  knowledgeSnapshot?: KnowledgeSnapshot;
  noteSnapshot?: LearningNote[];
  connectionId?: string;
  assistantId?: string;
  textOnly?: boolean;
  assistantSnapshot?: import("./ai.ts").AssistantProfile;
  aiContext?: import("./ai.ts").AIContext;
}
export interface Source {
  coverage?: "full" | "excerpt";
  id: string;
  documentId: string;
  page: number;
  text: string;
  image?: boolean;
  documentName?: string;
  rect?: Rect;
  rects?: Rect[];
  deleted?: boolean;
}
export interface Turn {
  contextVersion?: string;
  startedAt?: string;
  progress?: TurnProgress;
  guideRevisionId?: string;
  id: string;
  conversationId: string;
  question: string;
  snapshot: QuestionSnapshot;
  answer: string;
  state: TurnState;
  error?: string;
  threadTurnId?: string;
  runtimeThreadId?: string;
  createdAt: string;
  requestId?: string;
  originTurnId?: string;
  model?: string;
  reasoningEffort?: string;
  tools?: ToolActivity[];
  toolSources?: Source[];
  tokenUsage?: { input: number; output: number; total: number };
  /** Last model request, independent of cumulative usage across tool calls. */
  contextUsage?: { tokens: number; window?: number; compactAt?: number; compacted?: boolean };
  readingSessionId?: string;
  connectionId?: string;
  connectionName?: string;
  switchedModel?: boolean;
  durationMs?: number;
}

export interface TurnProgress {
  stage: "queued" | "materials" | "background" | "compressing" | "connecting" | "thinking" | "reading" | "reviewing" | "answering";
  detail?: string;
  completed?: number;
  total?: number;
  updatedAt: string;
}

export interface SelectionRef {
  guideConversationId?: string;
  guideAnchor?: string;
  guideRevisionId?: string;
  id: string;
  kind: "rectangle" | "text" | "answer";
  documentId: string;
  documentName?: string;
  page: number;
  rotation: number;
  rect?: Rect;
  rects?: Rect[];
  text: string;
  image?: string;
  turnId?: string;
  deleted?: boolean;
}
export type AISettings = Pick<
  QuestionSnapshot,
  "model" | "reasoningEffort" | "webSearch" | "deepThinking" | "agentTools" | "connectionId" | "assistantId" | "textOnly" | "assistantSnapshot"
> & { execution?: AIExecutionPolicy; capacity?: ModelCapacity };
export interface CourseFile {
  path: string;
  hash: string;
  size: number;
  modifiedAt: number;
  documentId?: string;
  selected: boolean;
  importJobId?: string;
}
export interface DirectoryChange {
  path: string;
  type: "added" | "modified" | "moved" | "deleted";
  from?: string;
  hash?: string;
  size?: number;
  modifiedAt?: number;
}
export interface Course {
  id: string;
  name: string;
  root?: string;
  files: CourseFile[];
  documentIds: string[];
  selectedDocumentIds: string[];
  documentOrder?: "filename" | "manual";
  createdAt: string;
  updatedAt: string;
  changes: DirectoryChange[];
  scanId?: string;
  checkedAt?: string;
  offline?: string;
  knowledgeRevisionId?: string;
  knowledgeStale?: boolean;
  groups?: { id: string; name: string; documentIds: string[] }[];
  displayNames?: Record<string, string>;
  readingPosition?: { documentId: string; page: number; updatedAt: string };
  demo?: boolean;
}
export type ChapterState = "queued" | "reading" | "summarizing" | "completed" | "partial" | "failed" | "paused";
export interface KnowledgeChapter {
  sessionId?: string;
  checkpoint?: ReadingSeed;
  documentId: string;
  summary: string;
  state?: ChapterState;
  completed?: number;
  failed?: number;
  total?: number;
  sources?: Source[];
  updatedAt?: string;
  error?: string;
  summaryCompleted?: number;
}
export interface KnowledgeSnapshot {
  kind?: "guide";
  capturedAt: string;
  summary: string;
  chapters: { documentId: string; title: string; summary: string }[];
  sources: Source[];
  completed: number;
  total: number;
}
export interface KnowledgePage {
  documentId: string;
  page: number;
  state: "completed" | "failed";
  summary?: string;
  error?: string;
  sources: Source[];
}
export interface KnowledgeRevision {
  conversationId?: string;
  requestTurnId?: string;
  sourceTurnId?: string;
  requestId?: string;
  baseRevisionId?: string;
  publication?: "draft" | "adopted";
  questions?: import("./guide.ts").GuideQuestion[];
  reviewSessionId?: string;
  review?: import("./guide.ts").GuideReview;
  qualityIssues?: string[];
  retries?: (import("./ai-errors.ts").AIRetryStatus & { sessionId: string; key: string; title: string })[];
  guide?: import("./guide.ts").GuideSnapshot;
  tasks?: import("./guide.ts").GuideTask[];
  guideUsage?: import("./guide.ts").GuideUsage;
  coverage?: import("./guide.ts").GuideCoverage[];
  kind?: "guide";
  analyzedDocumentIds?: string[];
  notices?: string[];
  elapsedMs?: number;
  calls?: number;
  overviewChapters?: KnowledgeChapter[];
  courseSessionId?: string;
  baseCheckpoint?: ReadingSeed;
  checkpoint?: ReadingSeed;
  framework?: string;
  frameworkSources?: Source[];
  activePages?: number[];
  id: string;
  courseId: string;
  documentIds: string[];
  state: "building" | "paused" | "completed" | "partial" | "failed";
  pages: KnowledgePage[];
  total: number;
  chapters: KnowledgeChapter[];
  summary: string;
  summaryUpdatedAt?: string;
  error?: string;
  createdAt: string;
  settings: AISettings;
  courseDocumentIds?: string[];
  mode?: "chapters" | "course" | "overview";
  force?: boolean;
  cacheVersion?: string;
  phase?: "framework" | "reading" | "chapter" | "overview" | "preparing" | "planning" | "analyzing" | "synthesizing" | "reviewing";
  activeDocumentId?: string;
  resultVersion?: number;
  updatedAt?: string;
  reused?: number;
  reduction?: { key: string; chunks: string[]; next: string[]; offset: number };
}
export interface ContextSnapshot {
  readingSeed?: ReadingSeed;
  id: string;
  courseId?: string;
  documentIds: string[];
  knowledgeRevisionId?: string;
  conversationId?: string;
  title: string;
  turns: Turn[];
  notes?: LearningNote[];
  knowledgeSnapshot?: KnowledgeSnapshot;
  createdAt: string;
}
export interface ReadingSession {
  revision?: number;
  threadDeepThinking?: boolean;
  contextVersion?: string;
  forkFrom?: { threadId: string; turnId: string; connectionId: string; model: string; contextVersion?: string };
  readingSeed?: ReadingSeed;
  threadId?: string;
  connectionId?: string;
  model?: string;
  id: string;
  parentId?: string;
  parentTitle?: string;
  contextId: string;
  contextTitle?: string;
  sourceCount?: number;
  selection: SelectionRef;
  settings: AISettings;
  title: string;
  draft: string;
  layout: {
    x: number;
    y: number;
    width: number;
    height: number;
    minimized: boolean;
  };
  createdAt: string;
}
/** An immutable, completed boundary. Never points at an in-flight turn. */
export interface ReadingSeed {
  contextVersion?: string;
  level?: "course" | "document" | "conversation" | "reading";
  createdAt?: string;
  sessionId: string;
  through: number;
  title: string;
  documentIds: string[];
  completed: number;
  total: number;
  connectionId: string;
  model: string;
  threadId?: string;
  turnId?: string;
  mode: "fork" | "context";
  compressed?: boolean;
}
export interface KnowledgeReadTurn {
  imageCount?: number;
  evidenceThreadId?: string;
  evidence?: string[];
  id: string;
  key: string;
  prompt: string;
  images: string[];
  sources: Source[];
  pages: number[];
  answer: string;
  state: "pending" | "completed" | "failed";
  runtimeTurnId?: string;
  requestPending?: boolean;
  error?: string;
}
export interface KnowledgeReadSession {
  guide?: import("./guide.ts").GuideSnapshot;
  workerSessionIds?: string[];
  level?: "course" | "document" | "conversation" | "reading";
  ownerId?: string;
  cacheKey?: string;
  rootSessionId?: string;
  notices?: string[];
  analyzedDocumentIds?: string[];
  chapterResults?: KnowledgeChapter[];
  portableMemory?: { through: number; text: string };
  id: string;
  courseId: string;
  documentId?: string;
  documentIds: string[];
  title: string;
  settings: AISettings;
  parent?: ReadingSeed;
  threadId?: string;
  turns: KnowledgeReadTurn[];
  completedPages: number[];
  total: number;
  createdAt: string;
  checkpoint?: ReadingSeed;
  compressed?: boolean;
}
export interface LearningNote {
  id: string;
  courseId?: string;
  documentId?: string;
  title: string;
  text: string;
  sources: Source[];
  createdAt: string;
  updatedAt?: string;
  version?: number;
  deletedAt?: string;
  originTurnId?: string;
  originKind?: "turn" | "readingTurn";
  anchor?: SelectionRef;
}
export type MindMapScope = "course" | "document";
export interface MindMapNodeSource {
  documentId: string;
  documentName?: string;
  page: number;
}
export interface MindMapNode {
  id: string;
  parentId?: string;
  text: string;
  summary?: string;
  note?: string;
  color?: string;
  collapsed?: boolean;
  x?: number;
  y?: number;
  side?: "left" | "right";
  source?: MindMapNodeSource;
  link?: string;
}
export interface MindMap {
  id: string;
  scope: MindMapScope;
  courseId?: string;
  documentId?: string;
  title: string;
  rootId: string;
  nodes: MindMapNode[];
  layout: "tree" | "free";
  theme: "paper" | "colorful" | "mono";
  version: number;
  createdAt: string;
  updatedAt: string;
  generatedAt?: string;
  generatedWith?: {
    connectionId?: string;
    model?: string;
    focus?: string;
  };
}
export const activeStates: TurnState[] = ["preparing", "generating"];
export const stateLabels: Record<TurnState, string> = {
  preparing: "准备上下文",
  generating: "生成中",
  completed: "完成",
  stopped: "已停止",
  paused: "已暂停",
  failed: "失败",
  unknown: "结果未确认",
};
