import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type CodexStorage = { root: string; home: string; workspace: string };

export function codexStorage(dataDir: string, env: NodeJS.ProcessEnv = process.env, rootOverride?: string): CodexStorage {
  let canonical = path.resolve(dataDir);
  if (existsSync(canonical)) canonical = realpathSync(canonical);
  if (process.platform === "win32") canonical = canonical.toLowerCase();
  const key = createHash("sha256").update(canonical).digest("hex").slice(0, 20);
  // Packaged desktop apps can redirect LocalAppData to a private MSIX cache.
  // The profile directory stays the same when launched from Codex or 启动.cmd.
  const appData = process.platform === "win32"
    ? path.join(env.USERPROFILE || os.homedir(), ".powerpointer")
    : path.join(env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "PowerPointer");
  const root = path.resolve(rootOverride || env.LECTURE_CODEX_STORAGE_DIR || path.join(appData, "codex", key));
  return { root, home: path.join(root, "home"), workspace: path.join(root, "workspace") };
}

// A one-time credential import lets the official CLI manage its own login afterwards.
// In particular, a later logout must not silently import the desktop login again.
export function prepareCodexStorage(storage: CodexStorage, authSource?: string) {
  mkdirSync(storage.home, { recursive: true });
  mkdirSync(storage.workspace, { recursive: true });
  const marker = path.join(storage.home, "powerpointer-auth-initialized.json");
  if (existsSync(marker)) return;
  const source = authSource && path.join(authSource, "auth.json");
  if (source && existsSync(source)) {
    try { copyFileSync(source, path.join(storage.home, "auth.json"), constants.COPYFILE_EXCL); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  try { writeFileSync(marker, JSON.stringify({ initializedAt: new Date().toISOString() }), { flag: "wx" }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
}

export function isolatedCodexEnv(storage: CodexStorage, inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...inherited };
  for (const key of Object.keys(env)) {
    if (/^(OPENAI_API_KEY|CODEX_API_KEY|CODEX_ACCESS_TOKEN|OPENAI_BASE_URL|ACCESS_TOKEN|CODEX_HOME|CODEX_SQLITE_HOME|CODEX_THREAD_ID|CODEX_SESSION_ID|CODEX_TOOL_CALL_ID|CODEX_TASK_WORKSPACE_VERIFYING_IDENTITY|CODEX_INTERNAL_ORIGINATOR_OVERRIDE|CODEX_APP_TOOLS_.*|CODEX_APP_SERVER_.*)$/i.test(key)) delete env[key];
  }
  env.CODEX_HOME = storage.home;
  env.CODEX_SQLITE_HOME = storage.home;
  return env;
}

export function readLocalCodexSettings(file: string): { codexHome?: string; codexExecutable?: string } {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}
