import type { StudyScope, StudySource } from "../shared/study-notes.ts";
import type { AISettings, Turn } from "../shared/types.ts";
import type { Store } from "./store.ts";
import type { AIOptions } from "./codex.ts";

export interface StudyAnchor extends StudySource {
  conversationId: string;
  turnId: string;
}

// A course chat can span several decks. Rank actual questions on this deck,
// independently of conversation pinning, title edits and activity on other decks.
export function studySource(store: Store, scope: StudyScope, selected?: string): StudyAnchor | undefined {
  const row = store.db
    .prepare(
      `
    SELECT c.id AS conversationId, json_extract(c.body,'$.title') AS title, t.id AS turnId
    FROM records t JOIN records c ON c.kind='conversation' AND c.id=json_extract(t.body,'$.conversationId')
    WHERE json_extract(c.body,'$.courseId') IS ?
      AND coalesce(json_extract(c.body,'$.kind'),'chat')='chat'
      AND (c.id=? OR NOT coalesce(json_extract(c.body,'$.archived'),0))
      AND t.kind='turn'
      AND json_extract(t.body,'$.state')='completed'
      AND json_extract(t.body,'$.snapshot.documentId')=?
      AND coalesce(json_extract(t.body,'$.snapshot.courseId'),json_extract(c.body,'$.courseId')) IS ?
      AND length(trim(json_extract(t.body,'$.answer')))>0
    ORDER BY (c.id=?) DESC, json_extract(t.body,'$.createdAt') DESC, t.rowid DESC LIMIT 1
  `,
    )
    .get(scope.courseId ?? null, selected || "", scope.documentId, scope.courseId ?? null, selected || "") as
    | Omit<StudyAnchor, "current">
    | undefined;
  if (row) return { ...row, title: row.title || "课件对话", current: row.conversationId === selected };
}

export interface StudyContext {
  fork?: NonNullable<AIOptions["forkFrom"]>;
  history: NonNullable<AIOptions["portableHistory"]>;
  textPages: Set<number>;
  imagePages: Set<number>;
}

// Only the anchor is saved in the job. History and coverage are reconstructed
// once per run and never copied into notes or sent back to the UI.
export function studyContext(
  store: Store,
  scope: StudyScope,
  anchor: StudyAnchor,
  settings: AISettings,
  texts: Map<number, string>,
): StudyContext | undefined {
  const chat = store.conversation(anchor.conversationId);
  if (!chat || chat.courseId !== scope.courseId || chat.kind === "guide") return;
  const rows = store.db
    .prepare(
      `
    SELECT body FROM records WHERE kind='turn' AND json_extract(body,'$.conversationId')=?
      AND rowid <= (SELECT rowid FROM records WHERE kind='turn' AND id=?)
      AND json_extract(body,'$.state')='completed'
      AND coalesce(json_extract(body,'$.snapshot.documentId'),?)=?
      AND coalesce(json_extract(body,'$.snapshot.courseId'),?) IS ?
      ORDER BY rowid DESC LIMIT 8
  `,
    )
    .all(
      chat.id,
      anchor.turnId,
      chat.documentId,
      scope.documentId,
      chat.courseId ?? null,
      scope.courseId ?? null,
    ) as { body: string }[];
  const turns = rows.map((r) => JSON.parse(r.body) as Turn);
  const last = turns[0];
  if (last?.id !== anchor.turnId) return;
  const threadId = last.runtimeThreadId || chat.threadId;
  const connection = last.connectionId || last.snapshot.connectionId || chat.connectionId || "codex";
  const context: StudyContext = { history: [], textPages: new Set(), imagePages: new Set() };
  if (connection === settings.connectionId && threadId && last.threadTurnId)
    context.fork = { threadId, turnId: last.threadTurnId };

  let remaining = Math.min(
    3200,
    Math.floor((settings.capacity?.inputTokens || settings.capacity?.contextTokens || 32000) * 0.12),
  );
  for (const t of turns) {
    const s = t.snapshot;
    if (remaining >= 160) {
      const question = (
        "第" +
        s.page +
        "页 " +
        t.question +
        (s.selectedText ? " · " + s.selectedText : "")
      ).slice(0, Math.min(360, remaining / 2));
      const answer = t.answer
        .replace(/\]\(source:[^)]+\)/g, "]")
        .slice(0, Math.min(900, remaining - question.length));
      context.history.unshift({ role: "user", text: question }, { role: "assistant", text: answer });
      remaining -= question.length + answer.length;
    }
    if (!context.fork || (t.runtimeThreadId || chat.threadId) !== threadId) continue;
    for (const source of [...s.sources, ...(t.toolSources || [])]) {
      if (
        source.documentId !== scope.documentId ||
        source.deleted ||
        source.coverage === "excerpt" ||
        source.rect ||
        source.rects?.length
      )
        continue;
      const text = texts.get(source.page);
      if (text && text === source.text.replace(/\r\n/g, "\n").trim()) context.textPages.add(source.page);
      if (
        !s.textOnly &&
        source.image &&
        (source.coverage === "full" ||
          (s.images.length && (source.page === s.page || s.extraPages.includes(source.page))))
      )
        context.imagePages.add(source.page);
    }
  }
  return context;
}
