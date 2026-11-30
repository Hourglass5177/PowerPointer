import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import type { CodexDiscoverySource } from "../shared/ai.ts";

export type CodexCommand = { command: string; args: string[] };
export type CodexCandidate = { file: string; source: CodexDiscoverySource };
export type CodexDiscoveryOptions = { executable?: string; fallback?: string; env?: NodeJS.ProcessEnv; registeredDirectories?: string[] };
const execFileAsync = promisify(execFile);
const clean = (value: string) => value.trim().replace(/^"(.*)"$/, "$1");
export const explicitCodexPath = (options: CodexDiscoveryOptions) => clean(options.executable?.trim() || (options.env || process.env).LECTURE_CODEX_PATH?.trim() || "");

export function discoverCodexCandidates(options: CodexDiscoveryOptions = {}): CodexCandidate[] {
  const env = options.env || process.env;
  const configured = explicitCodexPath(options);
  if (configured) return [{ file: configured, source: options.executable?.trim() ? "manual" : "environment" }];

  const names = process.platform === "win32"
    ? ["codex.exe", "codex.com", "codex.cmd", "codex.ps1", "codex"]
    : ["codex"];
  const candidates: CodexCandidate[] = [];
  const addDirectory = (directory: string | undefined, source: CodexDiscoverySource) => {
    const folder = directory && clean(directory);
    if (folder) candidates.push(...names.map(name => ({ file: path.join(folder, name), source })));
  };
  // Try every PATH entry: an obsolete wrapper must not hide a working install.
  const searchPath = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1];
  for (const folder of (searchPath || "").split(path.delimiter)) addDirectory(folder, "path");
  if (process.platform === "win32") {
    if (env.APPDATA) addDirectory(path.join(env.APPDATA, "npm"), "npm");
    if (env.LOCALAPPDATA) {
      const bin = path.join(env.LOCALAPPDATA, "OpenAI", "Codex", "bin");
      addDirectory(bin, "desktop");
      // Desktop updates replace versioned directories while already-running apps
      // retain their old PATH. Discover the current install again on reconnect.
      try {
        const versions = readdirSync(bin, { withFileTypes: true })
          .filter(entry => entry.isDirectory())
          .flatMap(entry => {
            const folder = path.join(bin, entry.name);
            try { return [{ folder, modified: statSync(path.join(folder, "codex.exe")).mtimeMs }]; }
            catch { return []; }
          })
          .sort((a, b) => b.modified - a.modified || a.folder.localeCompare(b.folder));
        for (const { folder } of versions) addDirectory(folder, "desktop");
      } catch { /* Desktop CLI is not installed for this user. */ }
    }
  }
  for (const directory of options.registeredDirectories || []) addDirectory(directory, "windows");
  if (options.fallback) candidates.push({ file: clean(options.fallback), source: "legacy" });
  const seen = new Set<string>();
  return candidates.filter(candidate => {
    if (!existsSync(candidate.file)) return false;
    const key = process.platform === "win32" ? candidate.file.toLowerCase() : candidate.file;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

// Kept for callers that only resolve a command. Connection readiness is checked by Codex.open.
export function discoverCodexCommand(options: CodexDiscoveryOptions = {}): CodexCommand {
  if (explicitCodexPath(options)) return resolveCodexCommand(explicitCodexPath(options));
  for (const candidate of discoverCodexCandidates(options)) {
    try { return resolveCodexCommand(candidate.file); }
    catch { /* Continue past missing executables and stale npm wrappers. */ }
  }
  throw Error("找不到 Codex CLI。请安装官方 CLI 后重试；已安装时请检查安装是否完整。");
}

let registered: { at: number; value: Promise<string[]> } | undefined;
export function registeredCodexDirectories(refresh = false, signal?: AbortSignal, timeout?: number | null): Promise<string[]> {
  if (process.platform !== "win32") return Promise.resolve([]);
  if (!refresh && registered && Date.now() - registered.at < 60000) return registered.value;
  // Query package registration, never a fixed WindowsApps version or user profile.
  const command = "@(Get-AppxPackage -Name '*Codex*' | ForEach-Object { $_.InstallLocation }) | ConvertTo-Json -Compress";
  const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const value = execFileAsync(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true, signal, timeout: timeout || undefined, maxBuffer: Infinity, encoding: "utf8" })
    .then(({ stdout }) => {
      const result = JSON.parse(stdout.replace(/^\uFEFF/, "").trim() || "[]");
      return (Array.isArray(result) ? result : [result]).filter((p): p is string => typeof p === "string" && !!p).sort().map(p => path.join(p, "app", "resources"));
    }).catch(() => [] as string[]);
  registered = { at: Date.now(), value }; return value;
}

export function codexCommandFingerprint(command: CodexCommand) {
  return JSON.stringify([command.command, ...command.args].map(file => {
    const real = realpathSync(file), stat = statSync(real);
    return [process.platform === "win32" ? real.toLowerCase() : real, stat.size, stat.mtimeMs];
  }));
}

// Written by npm/pnpm into codex.cmd, codex.ps1 and the extensionless sh shim.
const shimEntry = /(?:%~?dp0%?|\$basedir)[\\/]+([^"'\r\n;%$]+?\.[cm]?js)(?=["'])/i;

// Node refuses .cmd/.bat without a shell (EINVAL) and cannot execute .ps1 or sh shims at all
// (EFTYPE/ENOENT). A shell would re-parse model and config arguments, so npm shims are unwrapped
// to their JS entry and run with the current Node; anything else must be a native program.
export function resolveCodexCommand(input: string): CodexCommand {
  const file = input.trim().replace(/^"(.*)"$/, "$1");
  if (!file || !existsSync(file))
    throw Error("找不到 Codex CLI。请通过官方方式安装，或在连接设置、local-settings.json 中填写 codex.exe 或 npm 生成的 codex.cmd 路径。");
  const unsupported = Error(`无法启动 ${file}。请填写 codex.exe，或 npm 全局安装生成的 codex.cmd、codex.ps1。`);
  if (!statSync(file).isFile()) throw unsupported;
  const ext = path.extname(file).toLowerCase();
  if (ext === ".exe" || ext === ".com" || (!ext && process.platform !== "win32")) return { command: file, args: [] };
  if (/^\.[cm]?js$/.test(ext)) return { command: process.execPath, args: [file] };
  if (ext && ![".cmd", ".bat", ".ps1"].includes(ext)) throw unsupported;
  const relative = shimEntry.exec(readFileSync(file, "utf8"))?.[1];
  const entry = relative && path.resolve(path.dirname(file), relative);
  if (!entry || !existsSync(entry)) throw unsupported;
  return { command: process.execPath, args: [entry] };
}
