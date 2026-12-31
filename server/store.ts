import { guideTurnForView } from "../shared/guide-view.ts";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import type { Source, Document, Conversation, Turn, LearningNote, KnowledgeRevision } from "../shared/types.ts";
import { tokenize, search } from "./search.ts";
import { compactTurn } from "./explanation-context.ts";
export class Store {
  db: DatabaseSync;
  private sourceIndex?: Map<string, Source>;
  private collectSources(value: any) {
    if (!value || typeof value !== "object") return;
    if (typeof value.id === "string" && typeof value.documentId === "string" && Number.isInteger(value.page) && typeof value.text === "string") this.sourceIndex?.set(value.id, value);
    for (const child of Object.values(value)) if (child && typeof child === "object") this.collectSources(child);
  }
  restoreSources(turn: Turn): Turn {
    if (!turn.answer || !turn.snapshot) return turn;
    const links = [...turn.answer.matchAll(/\]\(source:([^\s)]+)\)/g)].map(m => m[1]);
    const known = new Set([...turn.snapshot.sources, ...(turn.toolSources || [])].map(s => s.id));
    const missing = links.filter(id => !known.has(id));
    if (!missing.length) return turn;
    if (!this.sourceIndex) {
      this.sourceIndex = new Map();
      for (const row of this.db.prepare("SELECT body FROM records WHERE kind IN ('turn','readingTurn','knowledge','knowledgeSession','context')").all() as {body:string}[]) this.collectSources(JSON.parse(row.body));
    }
    const allowed = turn.snapshot.documentIds || [turn.snapshot.documentId];
    // A tool-generated page reference can be recovered even when its source object
    // was omitted: require an unambiguous allowed document and the exact text hash.
    for (const id of missing) {
      if (this.sourceIndex.has(id)) continue;
      const match = /^course-([a-f0-9]{12})-p([1-9]\d*)-([a-f0-9]{8})$/.exec(id);
      if (!match) continue;
      const candidates = allowed.filter(documentId => documentId.startsWith(match[1]));
      if (candidates.length !== 1) continue;
      const document = this.document(candidates[0]), page = Number(match[2]);
      if (!document || page > document.pages) continue;
      const row = this.db.prepare("SELECT text FROM pages WHERE doc=? AND page=?").get(document.id, page) as {text: string} | undefined;
      if (!row || createHash("sha256").update(row.text).digest("hex").slice(0, 8) !== match[3]) continue;
      this.sourceIndex.set(id, {id, documentId: document.id, documentName: document.name, page, text: row.text, image: false});
    }
    const recovered = [...new Set(missing)].map(id => this.sourceIndex!.get(id)).filter((s): s is Source => !!s && allowed.includes(s.documentId));
    if (!recovered.length) return turn;
    return {...turn, toolSources:[...(turn.toolSources || []), ...recovered.map(s => ({...s, deleted: !this.document(s.documentId) || s.deleted}))]};
  }
  private transactionDepth = 0;
  constructor(public dir: string) {
    mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(path.join(dir, "library.sqlite"));
    this.db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS records (kind TEXT, id TEXT, body TEXT NOT NULL, PRIMARY KEY(kind,id)); CREATE TABLE IF NOT EXISTS pages(doc TEXT,page INTEGER,text TEXT, PRIMARY KEY(doc,page));",
    );
    const version = (
      this.db.prepare("PRAGMA user_version").get() as { user_version: number }
    ).user_version;
    if (version < 2) {
      const backup = path.join(dir, "before-power-pointer-v2.sqlite");
      if (!existsSync(backup) && this.all("document").length)
        this.db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
      this.db.exec(
        "CREATE VIRTUAL TABLE IF NOT EXISTS page_fts USING fts5(doc UNINDEXED,page UNINDEXED,tokens,tokenize='unicode61');",
      );
      this.transaction(() => {
        this.db.exec("DELETE FROM page_fts");
        const insert = this.db.prepare(
          "INSERT INTO page_fts(doc,page,tokens) VALUES(?,?,?)",
        );
        for (const p of this.db
          .prepare("SELECT doc,page,text FROM pages")
          .all() as { doc: string; page: number; text: string }[])
          insert.run(p.doc, p.page, tokenize(p.text).join(" "));
        this.db.exec("PRAGMA user_version=2");
      });
    }
    if (version < 3) {
      const backup = path.join(dir, "before-learning-v3.sqlite");
      if (!existsSync(backup) && (this.db.prepare("SELECT COUNT(*) AS n FROM records").get() as { n: number }).n)
        this.db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
      this.transaction(() => {
        for (const note of this.all<LearningNote>("note")) {
          const turn = this.turn(note.id);
          this.put("note", { ...note, version: note.version || 1, updatedAt: note.updatedAt || note.createdAt, documentId: note.documentId || turn?.snapshot.documentId || note.sources[0]?.documentId, originTurnId: note.originTurnId || turn?.id, originKind: note.originKind || (turn ? "turn" : undefined), anchor: note.anchor || turn?.snapshot.selections?.[0] });
        }
        for (const r of this.all<KnowledgeRevision>("knowledge")) this.put("knowledge", {
          ...r, resultVersion: r.resultVersion || 1,
          chapters: r.chapters.map(c => {
            const pages = r.pages.filter(p => p.documentId === c.documentId);
            const completed = pages.filter(p => p.state === "completed").length;
            const failed = pages.filter(p => p.state === "failed").length;
            return { ...c, state: c.state || (failed ? "partial" : "completed"), completed: c.completed ?? completed, summaryCompleted: c.summaryCompleted ?? completed, failed: c.failed ?? failed, total: c.total ?? this.document(c.documentId)?.pages ?? pages.length };
          }),
        });
        this.db.exec("PRAGMA user_version=3");
      });
    }
    if (version < 4) {
      const backup = path.join(dir, "before-ai-v4.sqlite");
      if (!existsSync(backup) && (this.db.prepare("SELECT COUNT(*) AS n FROM records").get() as { n: number }).n)
        this.db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
      this.transaction(() => {
        for (const c of this.all<Conversation>("conversation")) this.put("conversation", { ...c, connectionId: c.connectionId || "codex" });
        for (const kind of ["turn", "readingTurn"]) for (const t of this.all<Turn>(kind)) this.put(kind, { ...t, connectionId: t.connectionId || "codex", snapshot: { ...t.snapshot, connectionId: t.snapshot.connectionId || "codex" } });
        for (const kind of ["reading", "knowledge"]) for (const r of this.all<{ id: string; settings?: Record<string, unknown> }>(kind)) this.put(kind, { ...r, settings: { ...r.settings, connectionId: r.settings?.connectionId || "codex" } });
        this.db.exec("PRAGMA user_version=4");
      });
    }
    // Streaming re-reads a conversation many times a second; it must not parse every turn.
    this.db.exec("CREATE INDEX IF NOT EXISTS turn_conversation ON records(json_extract(body,'$.conversationId')) WHERE kind='turn'");
    // Finding a deck's most recent discussion should not deserialize its chat attachments.
    this.db.exec(`CREATE INDEX IF NOT EXISTS completed_deck_turn ON records(
      json_extract(body,'$.snapshot.documentId'),json_extract(body,'$.conversationId'),
      json_extract(body,'$.createdAt') DESC,json_extract(body,'$.snapshot.courseId'),id
    ) WHERE kind='turn' AND json_extract(body,'$.state')='completed' AND length(trim(json_extract(body,'$.answer')))>0`);
  }
  removeStudyContext(owner:string) {
    this.remove("nativeContinuation",owner);
    this.db.prepare("DELETE FROM records WHERE kind='contextMaterial' AND json_extract(body,'$.owner')=?").run(owner);
  }
  all<T>(kind: string): T[] {
    return (
      this.db
        .prepare("SELECT body FROM records WHERE kind=? ORDER BY rowid")
        .all(kind) as { body: string }[]
    ).map((r) => JSON.parse(r.body));
  }
  get<T>(kind: string, id: string): T | undefined {
    const r = this.db
      .prepare("SELECT body FROM records WHERE kind=? AND id=?")
      .get(kind, id) as { body: string } | undefined;
    return r ? JSON.parse(r.body) : undefined;
  }
  put<T extends { id: string }>(kind: string, obj: T) {
    this.db
      .prepare(
        "INSERT INTO records(kind,id,body) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body",
      )
      .run(kind, obj.id, JSON.stringify(obj));
    if (kind==="turn") this.guideCache.delete(obj.id);
    if (kind === "turn" || kind === "readingTurn") {
      const turn = obj as unknown as Turn;
      this.explanationCache.delete(kind + ":" + (turn.readingSessionId || turn.conversationId));
    }
    if (this.sourceIndex) this.collectSources(obj);
    return obj;
  }
  remove(kind: string, id: string) {
    if (kind==="turn") this.guideCache.delete(id);
    if (kind === "turn" || kind === "readingTurn")
      for (const [key, turns] of this.explanationCache)
        if (key.startsWith(kind + ":") && turns.some(t => t.id === id)) this.explanationCache.delete(key);
    this.db.prepare("DELETE FROM records WHERE kind=? AND id=?").run(kind, id);
  }
  transaction<T>(fn: () => T): T {
    const depth = this.transactionDepth;
    this.db.exec(depth ? `SAVEPOINT nested_${depth}` : "BEGIN IMMEDIATE");
    this.transactionDepth++;
    try {
      const result = fn();
      this.db.exec(depth ? `RELEASE SAVEPOINT nested_${depth}` : "COMMIT");
      return result;
    } catch (e) {
      this.guideCache.clear();
      this.explanationCache.clear();
      this.db.exec(depth ? `ROLLBACK TO SAVEPOINT nested_${depth}; RELEASE SAVEPOINT nested_${depth}` : "ROLLBACK");
      throw e;
    } finally {
      this.transactionDepth--;
    }
  }
  searchDocuments(documentIds: string[], query: string, limit = Infinity) {
    const pages = documentIds.flatMap(documentId => this.pages(documentId).map(p => ({ ...p, documentId })));
    return search(pages.map((p, i) => ({ page: i, text: p.text })), query, limit).map(hit => ({ ...pages[hit.page], rank: -hit.score }));
  }
  removePages(id: string) {
    this.db.prepare("DELETE FROM pages WHERE doc=?").run(id);
    this.db.prepare("DELETE FROM page_fts WHERE doc=?").run(id);
  }
  document(id: string) {
    return this.get<Document>("document", id);
  }
  conversation(id: string) {
    return this.get<Conversation>("conversation", id);
  }
  turn(id: string) {
    return this.get<Turn>("turn", id);
  }
  hasTurns(id:string) {
    return !!this.db.prepare("SELECT 1 FROM records WHERE kind='turn' AND json_extract(body,'$.conversationId')=? LIMIT 1").get(id);
  }
  // Stable objects allow the live delta encoder to skip unchanged answers.
  private guideCache = new Map<string, Turn>();
  guideView(id:string) {
    const keys = this.db.prepare("SELECT id FROM records WHERE kind='turn' AND json_extract(body,'$.conversationId')=? ORDER BY rowid").all(id) as {id:string}[];
    return keys.map(({id})=>{
      let value=this.guideCache.get(id);
      if(!value){
        value=guideTurnForView(this.restoreSources(this.get<Turn>("turn",id)!));
        if(this.guideCache.size>=160) this.guideCache.delete(this.guideCache.keys().next().value!);
        this.guideCache.set(id,value);
      }
      return value;
    });
  }
  turnsOf(conversationId: string): Turn[] {
    return (
      this.db
        .prepare("SELECT body FROM records WHERE kind='turn' AND json_extract(body,'$.conversationId')=? ORDER BY rowid")
        .all(conversationId) as { body: string }[]
    ).map((r) => this.restoreSources(JSON.parse(r.body)));
  }
  // A prepared boundary is shared by sibling windows. Keep only small
  // projections in memory; a write or rollback invalidates the affected view.
  private explanationCache = new Map<string, Turn[]>();
  explanationTurns(id: string, reading = false): Turn[] {
    const key = (reading ? "readingTurn:" : "turn:") + id;
    const cached = this.explanationCache.get(key);
    if (cached) return cached;
    const rows = this.db.prepare("SELECT body FROM records WHERE kind=? AND json_extract(body,?)=? AND json_extract(body,'$.state')='completed' ORDER BY rowid");
    const turns: Turn[] = [];
    for (const row of rows.iterate(reading ? "readingTurn" : "turn", reading ? "$.readingSessionId" : "$.conversationId", id)) {
      const turn = compactTurn(JSON.parse(row.body as string));
      const previous = turns.at(-1);
      if (previous?.contextUsage?.compacted && previous.runtimeThreadId === turn.runtimeThreadId && turn.contextUsage)
        turn.contextUsage.compacted = true;
      turns.push(turn);
    }
    if (this.explanationCache.size >= 8) this.explanationCache.delete(this.explanationCache.keys().next().value!);
    this.explanationCache.set(key, turns);
    return turns;
  }
  nearbyPages(doc: string, page: number) {
    return this.db.prepare("SELECT page,text FROM pages WHERE doc=? AND page BETWEEN ? AND ? ORDER BY page")
      .all(doc, page - 2, page + 2) as { page: number; text: string }[];
  }
  pages(doc: string) {
    return this.db
      .prepare("SELECT page,text FROM pages WHERE doc=? ORDER BY page")
      .all(doc) as { page: number; text: string }[];
  }
  page(doc: string, page: number, text: string) {
    this.transaction(() => {
      this.db
        .prepare("INSERT OR REPLACE INTO pages(doc,page,text) VALUES(?,?,?)")
        .run(doc, page, text);
      this.db
        .prepare("DELETE FROM page_fts WHERE doc=? AND page=?")
        .run(doc, page);
      this.db
        .prepare("INSERT INTO page_fts(doc,page,tokens) VALUES(?,?,?)")
        .run(doc, page, tokenize(text).join(" "));
    });
  }
  close() {
    this.db.close();
  }
}
