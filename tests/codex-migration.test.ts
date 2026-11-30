import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { codexStorage } from "../server/codex-storage.ts";
import { migrateCodexStorage } from "../server/codex-migration.ts";

const parent = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", child = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
function fixture(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pointer-migrate-")), projectRoot = path.join(dir, "project"), dataDir = path.join(projectRoot, "data"), sourceHome = path.join(dir, "desktop");
  for (const d of [dataDir, sourceHome]) mkdirSync(d, { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = new DatabaseSync(path.join(dataDir, "library.sqlite"));
  app.exec("CREATE TABLE records(kind TEXT,id TEXT,body TEXT)");
  app.prepare("INSERT INTO records VALUES(?,?,?)").run("conversation", "visible", JSON.stringify({ threadId: child, parent: { threadId: parent, turnId: "boundary" } })); app.close();
  const state = new DatabaseSync(path.join(sourceHome, "state_5.sqlite"));
  state.exec("CREATE TABLE _sqlx_migrations(version INTEGER PRIMARY KEY,checksum BLOB); INSERT INTO _sqlx_migrations VALUES(1,x'0102'); CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,rollout_path TEXT,history_mode TEXT,archived INTEGER,project_id TEXT,originator TEXT); CREATE TABLE thread_dynamic_tools(thread_id TEXT,name TEXT); CREATE TABLE projects(id TEXT);");
  const paths: string[] = [];
  for (const [id, cwd, compressed, mode] of [[parent, path.join(dataDir, "ai-context"), true, "paginated"], [child, path.join(dataDir, "ai-context"), false, "paginated"], ["legacy", path.join(projectRoot, "output", "ai-context"), true, "legacy"], ["development", projectRoot, false, "paginated"], ["unrelated", path.join(dir, "outside", "ai-context"), false, "paginated"]] as const) {
    const log = path.join(sourceHome, `${id}.jsonl`), raw = Buffer.from(JSON.stringify({ type: "session_meta", payload: { id, cwd, session_id: id === child ? parent : id } }) + "\n");
    const file = log + (compressed ? ".zst" : ""); paths.push(file);
    writeFileSync(file, compressed ? zstdCompressSync(raw) : raw);
    state.prepare("INSERT INTO threads VALUES(?,?,?,?,?,?,?)").run(id, path.toNamespacedPath(cwd), id === "legacy" ? file : log, mode, id === parent ? 1 : 0, "desktop-project", "Codex Desktop");
    state.prepare("INSERT INTO thread_dynamic_tools VALUES(?,?)").run(id, "reader");
  }
  state.close();
  const history = new DatabaseSync(path.join(sourceHome, "thread_history_1.sqlite"));
  history.exec("CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT); CREATE TABLE thread_items(thread_id TEXT,item_json TEXT); CREATE TABLE thread_history_projection_state(thread_id TEXT,next_rollout_byte_offset INTEGER)");
  for (const id of [parent, child, "development", "unrelated"]) {
    history.prepare("INSERT INTO thread_turns VALUES(?,?)").run(id, "boundary");
    history.prepare("INSERT INTO thread_items VALUES(?,?)").run(id, '{"opaque":"history"}');
    history.prepare("INSERT INTO thread_history_projection_state VALUES(?,?)").run(id, 42);
  }
  history.close();
  return { sourceHome, dataDir, projectRoot, storage: codexStorage(dataDir, {}, path.join(dir, "runtime")), paths };
}
test("选择应用线程并保留压缩历史、分页记录和祖先，排除开发对话；重跑不覆盖新数据", t => {
  const f = fixture(t), sourceBefore = readFileSync(path.join(f.sourceHome, "state_5.sqlite"));
  mkdirSync(f.storage.home, { recursive: true });
  const result = migrateCodexStorage(f);
  assert.deepEqual(new Set(result.threads.map(r => r.id)), new Set([parent, child, "legacy"]));
  for (const r of result.threads) { assert.deepEqual(readFileSync(r.path), readFileSync(r.sourcePath)); assert.equal(path.basename(r.path), path.basename(r.sourcePath)); }
  const state = new DatabaseSync(path.join(f.storage.home, "state_5.sqlite"));
  assert.ok(state.prepare("SELECT * FROM threads").all().every(r => r.cwd === f.storage.workspace && r.project_id === null && r.archived === 0));
  assert.ok(state.prepare("SELECT rollout_path FROM threads").all().every(r => String(r.rollout_path).endsWith(".jsonl")));
  state.prepare("UPDATE threads SET originator='changed' WHERE id=?").run(child); state.close();
  const history = new DatabaseSync(path.join(f.storage.home, "thread_history_1.sqlite"));
  assert.equal(history.prepare("SELECT COUNT(*) AS n FROM thread_turns").get()!.n, 2);
  assert.equal(history.prepare("SELECT next_rollout_byte_offset FROM thread_history_projection_state WHERE thread_id=?").get(parent)!.next_rollout_byte_offset, 42); history.close();
  assert.deepEqual(migrateCodexStorage(f), result);
  const again = new DatabaseSync(path.join(f.storage.home, "state_5.sqlite"));
  assert.equal(again.prepare("SELECT originator FROM threads WHERE id=?").get(child)!.originator, "changed"); again.close();
  assert.deepEqual(readFileSync(path.join(f.sourceHome, "state_5.sqlite")), sourceBefore);
});
test("缺失历史时中止，不安装不完整的目标，也不改源库", t => {
  const f = fixture(t); rmSync(f.paths[0]);
  assert.throws(() => migrateCodexStorage(f), /历史文件缺失/);
  assert.equal(existsSync(f.storage.home), false);
  assert.equal(existsSync(f.paths[1]), true);
});
test("拒绝覆盖已使用的目标库", t => {
  const f = fixture(t); mkdirSync(f.storage.home, { recursive: true }); writeFileSync(path.join(f.storage.home, "new-session"), "keep");
  assert.throws(() => migrateCodexStorage(f), /避免覆盖新会话/);
  assert.equal(readFileSync(path.join(f.storage.home, "new-session"), "utf8"), "keep");
});
