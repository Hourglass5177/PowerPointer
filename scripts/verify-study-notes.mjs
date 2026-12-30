// node --import tsx scripts/verify-study-notes.mjs
// Local-only reader with a disposable library, real note APIs and a deterministic model.
import { chromium } from "playwright";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { once, EventEmitter } from "node:events";
import path from "node:path";
import express from "express";
import assert from "node:assert/strict";
import { Store } from "../server/store.ts";
import { StudyTasks } from "../server/study-tasks.ts";
import { studyRoutes } from "../server/study-routes.ts";
import { NotesService } from "../server/notes.ts";
import { attachLiveEvents } from "../server/live-events.ts";
import { createServer } from "vite";

const dir = mkdtempSync(path.join(tmpdir(), "study-reader-"));
const store = new Store(dir),
  events = new EventEmitter();
const doc = {
  id: "a".repeat(64),
  name: "第 1 章　计算机网络概述",
  pages: 3,
  page: 1,
  rotation: 0,
  zoom: 1,
  indexStatus: "ready",
};
const scope = { documentId: doc.id };
store.put("document", doc);
const conversationId = randomUUID();
store.put("conversation", { id: conversationId, documentId: doc.id, title: "电路交换为什么要预留带宽" });
store.put("turn", {
  id: randomUUID(),
  conversationId,
  state: "completed",
  createdAt: new Date().toISOString(),
  question: "为什么要预留带宽？",
  answer: "连接期间独占带宽。",
  snapshot: { documentId: doc.id, page: 1, sources: [], images: [] },
});
for (let page = 1; page <= 3; page++) store.page(doc.id, page, "网络协议与交换方式 " + page);
const note = new NotesService(store, () => {}).create({
  ...scope,
  title: "课堂补充",
  text: "连接期间预留资源。",
});
const notify = (key) => events.emit("study:" + key);
const requests = [];
const tasks = new StudyTasks(
  store,
  notify,
  async (input) => {
    requests.push(input.prompt);
    assert.equal(!!input.study, requests.length === 1);
    input.activity("撰写笔记");
    input.usage(136);
    return {
      text:
        requests.length === 1
          ? "## §1.1 通信与计算机网络 [1]\n### 一、网络协议\n1. **三要素**　语法、语义、同步。\n2. **作用**　约定通信双方怎样交换信息。\n## §1.2 计算机网络的演化 [2,3]\n### 一、电路交换\n1. 建立连接 → 传送数据 → 释放连接。\n2. 连接期间，双方独占分配到的带宽。\n3. 即使暂时没有数据要传，这部分带宽也一直占着。"
          : "## §1.1 通信与计算机网络 [1]\n### 一、网络协议\n1. **三要素**　语法、语义、同步。\n2. 约定交换信息的规则。",
    };
  },
  async (s) => s,
  async () => ({ id: doc.id, version: 2, pages: [1, 2, 3].map((page) => ({ page })), outline: [] }),
);
const app = express();
app.use(express.json());
studyRoutes(app, tasks, notify);
const models = [
  {
    connectionId: "codex",
    model: "local",
    displayName: "本地示例",
    capabilities: { vision: true },
    isDefault: true,
    supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "" }],
    defaultReasoningEffort: "medium",
  },
];
const data = {
  "/api/auth": { authenticated: true },
  "/api/models": models,
  "/api/documents": [doc],
  "/api/notes": [note],
  "/api/ai/config": {
    connections: [{ id: "codex", name: "Codex", protocol: "codex", enabled: true, models }],
    assistants: [],
    preferences: { favorites: [], recent: [], names: {}, defaultConnectionId: "codex" },
  },
};
const token = randomUUID();
app.get("/api/bootstrap", (_, res) => res.cookie("lecture_session", token).json({ csrf: token }));
app.use((req, res, next) => {
  if (req.path.endsWith("/pdf")) return res.sendFile(path.resolve("samples/微积分入门.pdf"));
  if (req.path.startsWith("/api/")) return res.json(data[req.path] || []);
  next();
});
const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
  appType: "spa",
});
app.use(vite.middlewares);
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
const live = attachLiveEvents(server, {
  origin,
  token,
  events,
  resolve: (channel) => {
    if (channel === "/api/study/file:" + doc.id)
      return { event: "study:file:" + doc.id, snapshot: () => tasks.view(scope) };
    return { event: "none", snapshot: () => ({ sessions: [], turns: [] }) };
  },
});
const executablePath = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
].find((x) => x && existsSync(x));
let browser, page;
try {
  browser = await chromium.launch({ headless: true, executablePath });
  page = await browser.newPage({ viewport: { width: 1430, height: 880 } });
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  page.setDefaultTimeout(7000);
  await page.addInitScript((id) => {
    localStorage.setItem("lecture-last-doc", id);
    localStorage.setItem("pointer-guide-completed", "1");
    localStorage.setItem("lecture-chat-open", "true");
  }, doc.id);
  await page.goto(origin);
  const click = async (name) => page.getByRole("button", { name, exact: true }).first().click();
  const shot = async (name) => {
    if (process.env.STUDY_SCREENSHOTS)
      await page.screenshot({ path: path.join(process.env.STUDY_SCREENSHOTS, name + ".png") });
  };
  await page.locator(".side-tabs").getByText("笔记").click();
  const reuse = page.getByRole("checkbox", { name: /沿用最近对话.*预留带宽/ });
  await reuse.waitFor();
  assert.equal(await reuse.isChecked(), true);
  await page.getByLabel("笔记整理要求").fill("保留关键步骤");
  await shot("empty");
  await click("生成笔记");
  await page.getByText("一、电路交换").waitFor();
  assert.equal(requests.length, 1);
  assert.match(requests[0], /保留关键步骤/);
  await shot("side");
  await click("展开笔记");
  await click("笔记目录");
  await click("增大字号");
  await shot("wide");
  await click("查看第 1 页来源");
  await click("在课件中查看");
  await page.getByLabel("展开笔记").waitFor();
  await click("编辑");
  const box = page.getByLabel("小节正文");
  await box.fill((await box.inputValue()) + "\n\n我补充的例子");
  await click("插入摘录");
  await page.locator(".study-pick button").first().click();
  assert.match(await box.inputValue(), /⟦摘录 1⟧/);
  assert.ok(!(await box.inputValue()).includes(note.id));
  await click("保存");
  await page.locator(".study-clip").waitFor();
  await click("更新本节");
  await reuse.uncheck();
  await click("生成修改建议");
  await page.locator(".study-review select").selectOption("merge");
  await click("采纳 1 节");
  await page.locator(".study-part").getByText("约定交换信息的规则。").waitFor();
  await page.locator(".study-clip").waitFor();
  await page.getByText("我补充的例子", { exact: true }).waitFor();
  await page.locator(".study-actions button[title=历史版本]").first().click();
  await click("恢复此版本");
  await page.locator(".study-history").waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 412, height: 800 });
  await page.locator(".mobile-reading-tabs").getByText("笔记").click();
  await page.locator(".study-clip").waitFor();
  await shot("narrow");
  assert.ok(await page.locator(".study").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await click("我的摘录");
  await page.locator(".note-list-item").first().waitFor();
  assert.equal(requests.length, 2);
  assert.deepEqual(errors, []);
  console.log("Study reader flow passed");
} catch (error) {
  if (page) console.error((await page.locator("body").innerText()).slice(-720));
  throw error;
} finally {
  await browser?.close();
  live.close();
  server.close();
  await vite.close();
  tasks.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
