import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { Codex } from "../server/codex.ts";
import { codexStorage, isolatedCodexEnv, prepareCodexStorage } from "../server/codex-storage.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pointer-storage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("运行目录与共享 Codex home 独立；同一资料库稳定复用，不同资料库隔离", t => {
  const dir = fixture(t), data = path.join(dir, "data"), env = { USERPROFILE: dir, LOCALAPPDATA: dir, XDG_DATA_HOME: dir, CODEX_HOME: path.join(dir, "desktop") };
  const storage = codexStorage(data, env);
  assert.deepEqual(storage, codexStorage(data, env));
  assert.deepEqual(storage, codexStorage(data, { ...env, LOCALAPPDATA: path.join(dir, "redirected-msix-cache") }));
  assert.notEqual(storage.root, codexStorage(path.join(dir, "other"), env).root);
  assert.ok(!storage.workspace.startsWith(data + path.sep));
  const isolated = isolatedCodexEnv(storage, { ...env, CODEX_SQLITE_HOME: "shared", CODEX_SESSION_ID: "desktop", CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "Codex Desktop", CODEX_APP_TOOLS_PIPE_PATH: "pipe", CODEX_THREAD_ID: "parent", OPENAI_API_KEY: "secret", PATH: "cli", CODEX_APP_RUNTIME_CLI_PATH: "binary" });
  assert.equal(isolated.CODEX_HOME, storage.home); assert.equal(isolated.CODEX_SQLITE_HOME, storage.home);
  for (const key of ["CODEX_THREAD_ID", "CODEX_SESSION_ID", "CODEX_INTERNAL_ORIGINATOR_OVERRIDE", "CODEX_APP_TOOLS_PIPE_PATH", "OPENAI_API_KEY"]) assert.equal(isolated[key], undefined);
  assert.equal(isolated.PATH, "cli"); assert.equal(isolated.CODEX_APP_RUNTIME_CLI_PATH, "binary");
});
test("只初始化一次登录，不复制全局配置，退出后不会自动重新导入", t => {
  const dir = fixture(t), source = path.join(dir, "desktop"), storage = codexStorage(dir, {}, path.join(dir, "runtime"));
  mkdirSync(source); writeFileSync(path.join(source, "auth.json"), '{"fixture":true}'); writeFileSync(path.join(source, "config.toml"), "desktop");
  prepareCodexStorage(storage, source);
  assert.equal(readFileSync(path.join(storage.home, "auth.json"), "utf8"), '{"fixture":true}');
  assert.equal(existsSync(path.join(storage.home, "config.toml")), false);
  rmSync(path.join(storage.home, "auth.json")); prepareCodexStorage(storage, source);
  assert.equal(existsSync(path.join(storage.home, "auth.json")), false);
});
test("阅读工具仍使用资料库，派生进程与父进程使用相同独立目录", async t => {
  const dir = fixture(t), data = path.join(dir, "data"), root = path.join(dir, "runtime");
  const reader = { documentIds: ["doc"] } as any;
  const codex = new Codex(data, { agentTools: true, reader }, { storageRoot: root });
  const config = (codex as any).runtimeConfig;
  assert.ok(config["mcp_servers.lecture_reader"].args.includes(data));
  assert.equal(config.sqlite_home, path.join(root, "home"));
  const owners: Codex[] = [];
  t.mock.method(Codex.prototype, "connect", async function(this: Codex) { owners.push(this); });
  t.mock.method(Codex.prototype, "rpc", async (method: string) => method === "thread/fork" ? { thread: { id: "child" } } : {});
  assert.equal(await codex.fork("model", "parent", undefined, "turn"), "child");
  assert.equal(owners[0].storage.home, codex.storage.home);
  assert.equal(owners[0].cwd, codex.cwd);
  assert.equal((owners[0] as any).dataDir, data);
});
