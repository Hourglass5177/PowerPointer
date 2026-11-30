import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { codexStorage, prepareCodexStorage, readLocalCodexSettings } from "../server/codex-storage.ts";
import { migrateCodexStorage } from "../server/codex-migration.ts";

const { values } = parseArgs({ options: { "source-home": { type: "string" }, "source-sqlite-home": { type: "string" }, "data-dir": { type: "string" }, "storage-dir": { type: "string" } } });
const projectRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const local = readLocalCodexSettings(path.join(projectRoot, "local-settings.json"));
const dataDir = path.resolve(values["data-dir"] || process.env.LECTURE_DATA_DIR || path.join(projectRoot, "data"));
const sourceHome = values["source-home"] || process.env.CODEX_HOME || local.codexHome || path.join(os.homedir(), ".codex");
const storage = codexStorage(dataDir, process.env, values["storage-dir"]);
const manifest = migrateCodexStorage({ sourceHome, sourceSqliteHome: values["source-sqlite-home"], projectRoot, dataDir, storage });
prepareCodexStorage(storage, sourceHome);
console.log(JSON.stringify({ storage, threads: manifest.threads.length, references: manifest.references.length, rows: manifest.rows, manifest: path.join(storage.home, "powerpointer-migration.json"), message: "历史已迁移，原目录保持不变。确认新位置可续聊后，可在桌面 Codex 归档旧条目。" }, null, 2));
