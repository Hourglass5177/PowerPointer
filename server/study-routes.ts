import type { Express } from "express";
import { z } from "zod";
import { studyKey } from "../shared/study-notes.ts";
import { requireScope } from "./study-books.ts";
import { studySource } from "./study-context.ts";
import type { StudyTasks } from "./study-tasks.ts";
import { examIndex, examMatches } from "./study-exams.ts";

const uuid = z.string().uuid();
const scope = z.object({ courseId: uuid.optional(), documentId: z.string().regex(/^[a-f0-9]{64}$/) });
const settings = z.object({
  connectionId: z.string().optional(),
  model: z.string().optional(),
  reasoningEffort: z.string().optional(),
});

export function studyRoutes(app: Express, tasks: StudyTasks, notify: (id: string) => void) {
  app.get("/api/study/exams", (req, res) => {
    const s = scope.parse(req.query);
    requireScope(tasks.books.store, s);
    const index = examIndex(tasks.books.store, s);
    if (!index) return res.json(null);
    const book = tasks.books.find(studyKey(s));
    const sections = Object.fromEntries(
      (book ? tasks.books.parts(book) : []).map((part) => [
        part.id,
        examMatches(index, part.title + "\n" + part.text),
      ]),
    );
    res.json({ revision: index.revision, papers: index.papers, questions: index.questions, sections });
  });
  app.get("/api/study/versions{/:version}", (req, res) => {
    const s = scope.parse(req.query);
    requireScope(tasks.books.store, s);
    const book = tasks.books.find(studyKey(s));
    if (!book) throw Error("主笔记不存在");
    res.json(
      req.params.version
        ? tasks.books.preview(book, uuid.parse(req.params.version))
        : tasks.books.versions(book),
    );
  });
  app.post("/api/study/restore", (req, res) => {
    const s = scope.parse(req.body);
    tasks.books.restoreBook(s, uuid.parse(req.body.current), uuid.parse(req.body.version));
    notify(studyKey(s));
    res.json({ ok: true });
  });
  app.post("/api/study/reopen", (req, res) => {
    const s = scope.parse(req.body);
    tasks.reopen(s, uuid.parse(req.body.id));
    res.json({ ok: true });
  });
  app.get("/api/study/context", (req, res) => {
    const s = scope.parse(req.query);
    requireScope(tasks.books.store, s);
    const source = studySource(tasks.books.store, s, uuid.optional().parse(req.query.conversationId));
    res.json(source ? { title: source.title, current: source.current } : null);
  });
  app.get("/api/study", (req, res) => {
    const s = scope.parse(req.query);
    requireScope(tasks.books.store, s);
    res.json(tasks.view(s));
  });
  app.post("/api/study/start", (req, res) => {
    const s = scope.parse(req.body);
    const options = z
      .object({
        settings,
        request: z.string().trim().max(2400),
        sections: z.array(uuid).default([]),
        supplement: z.boolean().optional(),
        conversationId: uuid.optional(),
        independent: z.boolean().optional(),
        useExams: z.boolean().optional(),
      })
      .parse(req.body);
    tasks.start(s, options);
    res.json({ ok: true });
  });
  app.post("/api/study/action", (req, res) => {
    const s = scope.parse(req.body);
    const a = z
      .object({
        id: uuid,
        action: z.enum(["continue", "stop", "discard", "keep", "accept", "archive"]),
        settings: settings.optional(),
        choices: z
          .array(z.object({ id: uuid, version: uuid, choice: z.enum(["merge", "replace"]) }))
          .optional(),
      })
      .parse(req.body);
    tasks.action(s, a.id, a.action, a.choices, a.settings);
    res.json({ ok: true, remaining: a.action === "accept" ? tasks.view(s).proposals.length : undefined });
  });
  app.get("/api/study/:section/history", (req, res) => {
    const s = scope.parse(req.query),
      book = tasks.books.find(studyKey(s));
    requireScope(tasks.books.store, s);
    if (!book) throw Error("主笔记不存在");
    res.json(tasks.books.history(book, uuid.parse(req.params.section)));
  });
  app.patch("/api/study/:section", (req, res) => {
    const s = scope.parse(req.body);
    const body = z
      .union([
        z.object({ restore: uuid }),
        z.object({ title: z.string().trim().min(1).max(500), text: z.string().max(200000) }),
      ])
      .parse(req.body);
    const next = tasks.books.edit(s, uuid.parse(req.params.section), uuid.parse(req.body.version), body);
    notify(studyKey(s));
    res.json(next);
  });
}
