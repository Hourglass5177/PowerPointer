import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import type { CodexStorage } from "./codex-storage.ts";

type Row = Record<string, any>;
type MigratedThread = { id: string; sourceCwd: string; sourcePath: string; path: string; sha256: string; archived: boolean };
export type MigrationManifest = {
  version: 1; migratedAt: string; sourceHome: string; sourceSqliteHome: string; dataDir: string;
  storage: CodexStorage; references: string[]; threads: MigratedThread[]; rows: Record<string, number>;
};
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const normalized = (value: string) => {
  const absolute = path.resolve(value);
  return process.platform === "win32" ? path.toNamespacedPath(absolute).toLowerCase() : absolute;
};
const within = (root: string, file: string) => {
  const relative = path.relative(normalized(root), normalized(file));
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};
function latestDatabase(home: string, prefix: string, required = true) {
  const name = readdirSync(home).filter(n => new RegExp(`^${prefix}_\\d+\\.sqlite$`).test(n))
    .sort((a, b) => Number(b.match(/_(\d+)\.sqlite$/)![1]) - Number(a.match(/_(\d+)\.sqlite$/)![1]))[0];
  if (!name && required) throw Error(`未找到 ${prefix} 会话数据库：${home}`);
  return name;
}

export function applicationThreadReferences(dataDir: string) {
  const result = new Set<string>(), file = path.join(dataDir, "library.sqlite");
  if (!existsSync(file)) return result;
  const db = new DatabaseSync(file, { readOnly: true });
  const walk = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if ((key === "threadId" || key === "runtimeThreadId") && typeof item === "string" && /^[0-9a-f-]{36}$/i.test(item)) result.add(item);
      else if (typeof item === "object") walk(item);
    }
  };
  try {
    for (const row of db.prepare("SELECT kind,id,body FROM records").all()) {
      if (row.kind === "ownedThread") result.add(String(row.id));
      walk(JSON.parse(String(row.body)));
    }
  } finally { db.close(); }
  return result;
}

function cloneSubset(source: DatabaseSync, targetFile: string, ids: Set<string>, kind: "state" | "history", transform: (row: Row) => Row, counts: Record<string, number>) {
  const target = new DatabaseSync(targetFile);
  try {
    target.exec("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE");
    const schema = source.prepare("SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END").all() as Row[];
    for (const entry of schema.filter(s => s.type === "table")) target.exec(entry.sql);
    const insertRows = (table: string, rows: Row[]) => {
      counts[`${kind}.${table}`] = rows.length;
      if (!rows.length) return;
      const columns = Object.keys(rows[0]);
      const statement = target.prepare(`INSERT INTO ${quote(table)} (${columns.map(quote).join(",")}) VALUES (${columns.map(() => "?").join(",")})`);
      for (const row of rows) statement.run(...columns.map(c => row[c] as SQLInputValue));
    };
    for (const entry of schema.filter(s => s.type === "table")) {
      const table = entry.name as string;
      const columns = source.prepare(`PRAGMA table_info(${quote(table)})`).all().map(c => c.name);
      if (table === "_sqlx_migrations") insertRows(table, source.prepare(`SELECT * FROM ${quote(table)}`).all());
      else if (table === "threads") insertRows(table, [...ids].map(id => transform(source.prepare("SELECT * FROM threads WHERE id=?").get(id)!)));
      else if (columns.includes("thread_id")) {
        const statement = source.prepare(`SELECT * FROM ${quote(table)} WHERE thread_id=?`);
        insertRows(table, [...ids].flatMap(id => statement.all(id)));
      } else if (table === "thread_spawn_edges") {
        insertRows(table, (source.prepare(`SELECT * FROM ${quote(table)}`).all() as Row[]).filter(r => ids.has(r.parent_thread_id) && ids.has(r.child_thread_id)));
      }
    }
    for (const entry of schema.filter(s => s.type !== "table")) target.exec(entry.sql);
    target.exec("COMMIT");
    const integrity = target.prepare("PRAGMA integrity_check").get();
    if (integrity?.integrity_check !== "ok") throw Error(`迁移数据库校验失败：${kind}`);
    for (const [table, count] of Object.entries(counts)) {
      if (!table.startsWith(`${kind}.`)) continue;
      const n = target.prepare(`SELECT COUNT(*) AS n FROM ${quote(table.slice(kind.length + 1))}`).get()!.n;
      if (Number(n) !== count) throw Error(`迁移记录数不一致：${table}`);
    }
  } finally { target.close(); }
}

// Source databases are read-only. Installation is atomic and never merges over an
// existing runtime, so running this again cannot overwrite newer conversations.
export function migrateCodexStorage(options: { sourceHome: string; sourceSqliteHome?: string; projectRoot: string; dataDir: string; storage: CodexStorage }): MigrationManifest {
  const { storage } = options;
  const sourceHome = path.resolve(options.sourceHome), sourceSqliteHome = path.resolve(options.sourceSqliteHome || sourceHome);
  const dataDir = path.resolve(options.dataDir), manifestFile = path.join(storage.home, "powerpointer-migration.json");
  if (existsSync(manifestFile)) {
    const saved = JSON.parse(readFileSync(manifestFile, "utf8")) as MigrationManifest;
    if (normalized(saved.sourceHome) !== normalized(sourceHome) || normalized(saved.dataDir) !== normalized(dataDir)) throw Error("目标目录已有其他来源的迁移记录");
    return saved;
  }
  if (existsSync(storage.home) && readdirSync(storage.home).length) throw Error("目标会话目录已被使用；为避免覆盖新会话，请先处理目标目录后重试迁移");
  if (normalized(sourceHome) === normalized(storage.home) || within(sourceHome, storage.root)) throw Error("迁移目标必须独立于原 Codex 目录");
  const stateName = latestDatabase(sourceSqliteHome, "state");
  const historyName = latestDatabase(sourceSqliteHome, "thread_history", false);
  const state = new DatabaseSync(path.join(sourceSqliteHome, stateName), { readOnly: true });
  let history: DatabaseSync | undefined;
  mkdirSync(storage.root, { recursive: true });
  const stage = path.join(storage.root, `.migration-${randomUUID()}`);
  mkdirSync(stage);
  try {
    state.exec("BEGIN");
    if (historyName) { history = new DatabaseSync(path.join(sourceSqliteHome, historyName), { readOnly: true }); history.exec("BEGIN"); }
    const rows = state.prepare("SELECT * FROM threads").all() as Row[];
    const references = applicationThreadReferences(dataDir);
    const owned = rows.filter(row => path.basename(row.cwd) === "ai-context" && (within(options.projectRoot, row.cwd) || normalized(row.cwd) === normalized(path.join(dataDir, "ai-context"))));
    const ids = new Set(owned.map(row => String(row.id)));
    for (const id of references) {
      if (!ids.has(id)) throw Error(`应用引用的线程不在迁移范围内：${id}`);
    }
    if (!ids.size) throw Error("未找到 PowerPointer 历史线程");
    const manifest: MigrationManifest = { version: 1, migratedAt: new Date().toISOString(), sourceHome, sourceSqliteHome, dataDir, storage, references: [...references], threads: [], rows: {} };
    const files = new Map<string, string>();
    for (const row of owned) {
      let original = String(row.rollout_path);
      if (!existsSync(original) && existsSync(original + ".zst")) original += ".zst";
      if (!existsSync(original)) throw Error(`线程历史文件缺失，未修改原数据：${row.id}`);
      const raw = readFileSync(original);
      const body = raw.length >= 4 && raw.readUInt32LE(0) === 0xfd2fb528 ? zstdDecompressSync(raw) : raw;
      const firstLine = body.subarray(0, body.indexOf(10) < 0 ? body.length : body.indexOf(10)).toString("utf8");
      const meta = JSON.parse(firstLine).payload;
      if (meta.id !== row.id) throw Error(`线程历史文件与索引不一致：${row.id}`);
      for (const key of ["session_id", "forked_from_id", "forked_from_thread_id"]) {
        if (meta[key] && meta[key] !== row.id && !ids.has(meta[key])) throw Error(`线程 ${row.id} 的祖先 ${meta[key]} 不在迁移范围内`);
      }
      if (row.attached_thread_parent_id && !ids.has(row.attached_thread_parent_id)) throw Error(`线程 ${row.id} 的父线程不在迁移范围内`);
      // Codex parses the timestamp and ID from canonical rollout filenames.
      // Keep both the original name and its logical .jsonl / physical .zst distinction.
      const folder = path.join("sessions", "migrated");
      const relative = path.join(folder, path.basename(original));
      const target = path.join(stage, relative), final = path.join(storage.home, relative);
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(original, target);
      if (sha(readFileSync(target)) !== sha(raw)) throw Error(`历史文件复制校验失败：${row.id}`);
      // A logical .jsonl path also survives Codex expanding a compressed rollout.
      files.set(row.id, path.join(storage.home, folder, path.basename(row.rollout_path).replace(/\.zst$/, "")));
      manifest.threads.push({ id: row.id, sourceCwd: row.cwd, sourcePath: original, path: final, sha256: sha(raw), archived: !!row.archived });
    }
    if (!history && owned.some(row => row.history_mode === "paginated")) throw Error("分页会话缺少历史数据库，迁移已停止");
    cloneSubset(state, path.join(stage, stateName), ids, "state", row => {
      const migrated: Row = { ...row, cwd: storage.workspace, rollout_path: files.get(row.id) };
      // Desktop archiving must not disable a background ancestor inside the app.
      migrated.archived = 0;
      if ("archived_at" in migrated) migrated.archived_at = null;
      for (const key of ["project_id", "thread_section_id", "section_position", "section_entered_at_ms"]) if (key in migrated) migrated[key] = null;
      if ("is_pinned" in migrated) migrated.is_pinned = 0;
      if ("originator" in migrated) migrated.originator = "PowerPointer";
      return migrated;
    }, manifest.rows);
    if (history) cloneSubset(history, path.join(stage, historyName!), ids, "history", row => row, manifest.rows);
    for (const thread of manifest.threads) if (sha(readFileSync(thread.sourcePath)) !== thread.sha256) throw Error("迁移期间源历史发生变化，请关闭 PowerPointer 后重试");
    writeFileSync(path.join(stage, "powerpointer-migration.json"), JSON.stringify(manifest, null, 2));
    if (existsSync(storage.home)) rmdirSync(storage.home); // Only the previously checked empty destination.
    renameSync(stage, storage.home);
    mkdirSync(storage.workspace, { recursive: true });
    return manifest;
  } finally {
    history?.close(); state.close();
    // The only recursive removal is the unique staging directory under our root.
    if (within(storage.root, stage) && existsSync(stage)) rmSync(stage, { recursive: true, force: true });
  }
}
