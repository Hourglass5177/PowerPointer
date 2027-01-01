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
const otherDoc = { ...doc, id: "b".repeat(64), name: "第 2 章 网络分层" };
const conversations = ["电路交换", "网络分层"].map((title) => ({
  id: randomUUID(),
  title,
  documentId: doc.id,
  createdAt: new Date().toISOString(),
}));
const longText = (name) =>
  Array.from({ length: 80 }, (_, i) => "第 " + (i + 1) + " 段，" + name + "的阅读位置应当保留。").join("\n\n");
const replies = conversations.map((c) => [
  {
    id: randomUUID(),
    conversationId: c.id,
    question: c.title,
    state: "completed",
    answer: longText(c.title),
    createdAt: new Date().toISOString(),
    snapshot: {
      documentId: doc.id,
      conversationId: c.id,
      page: 1,
      selectedText: "",
      images: [],
      sources: [],
      extraPages: [],
      scope: "page",
    },
  },
]);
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
          : input.prompt.includes("本次仅修订小节「§1.2")
            ? "## §1.2 计算机网络的演化 [2,3]\n### 一、电路交换\n1. 先建立连接，再传输数据。\n2. 连接持续期间，链路预留带宽。"
            : "## §1.1 通信与计算机网络 [1]\n### 一、网络协议\n1. **三要素**　语法、语义、同步。\n2. 约定交换信息的规则。",
    };
  },
  async (s) => s,
  async () => ({ id: doc.id, version: 2, pages: [1, 2, 3].map((page) => ({ page })), outline: [] }),
);
const app = express();
app.use(express.json());
const references = [];
app.get("/api/attachments/clip.svg", (_, res) =>
  res
    .type("svg")
    .send(
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="grey"/></svg>',
    ),
);
app.post("/api/selections", (req, res) => {
  references.push(req.body);
  res.json(req.body.selection);
});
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
  "/api/documents": [doc, otherDoc],
  ["/api/documents/" + doc.id + "/conversations"]: conversations,
  "/api/notes": [
    note,
    {
      ...note,
      id: randomUUID(),
      title: "长摘录",
      text: longText("摘录"),
      anchor: {
        id: randomUUID(),
        documentId: doc.id,
        kind: "rectangle",
        page: 3,
        rotation: 0,
        rect: [10, 20, 210, 120],
        image: "clip.svg",
        text: "",
      },
    },
  ],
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
    const index = conversations.findIndex((c) => channel === "/api/conversations/" + c.id + "/events");
    if (index >= 0) return { event: "conversation:" + index, snapshot: () => replies[index] };
    if (channel === "/api/study/file:" + otherDoc.id)
      return {
        event: "other-book",
        snapshot: () => ({
          parts: Array.from({ length: 6 }, (_, i) => ({
            id: "layer-" + i,
            version: "one",
            pages: [1],
            text: longText("分层"),
            clips: [],
            title: i ? "分层 " + i : "另一章的主笔记",
          })),
          missing: [],
          proposals: [],
          preview: [],
        }),
      };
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
    localStorage.setItem("lecture-conv-" + id, "");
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
  await page.getByLabel("本节处理方式").selectOption("merge");
  await click("采纳本节");
  await page.locator(".study-part").getByText("约定交换信息的规则。").waitFor();
  await page.locator(".study-clip").waitFor();
  await page.getByText("我补充的例子", { exact: true }).waitFor();
  await page.locator(".study-actions button[title=历史版本]").first().click();
  await click("恢复此版本");
  await page.locator(".study-history").waitFor({ state: "hidden" });
  const update = async () => {
    await click("更新笔记");
    await reuse.uncheck();
    await click("生成修改建议");
    await page.getByRole("button", { name: "全部采纳" }).waitFor();
  };
  await update();
  await shot("review");
  await click("下一节");
  await click("看变化");
  await click("采纳本节");
  await page.getByText("1 节待采纳", { exact: true }).waitFor();
  await click("稍后处理");
  await page.locator(".study-copy").getByText("连接持续期间，链路预留带宽。").waitFor();
  await click("存入历史");
  await click("笔记历史");
  await page.getByText("继续采纳").waitFor();
  await shot("archive");
  await click("继续采纳");
  await click("采纳本节");
  await page.locator(".study-copy").getByText("约定交换信息的规则。").waitFor();
  await click("笔记历史");
  await page.locator(".version-item").filter({ hasText: "恢复单节" }).click();
  await click("对比当前");
  await click("恢复整篇");
  await click("确认恢复整篇");
  await page.locator(".study-copy").getByText("我补充的例子", { exact: true }).waitFor();
  await update();
  await click("展开笔记");
  await click("看变化");
  await shot("review-wide");
  await click("全部采纳");
  await page.locator(".study-copy").getByText("约定交换信息的规则。").waitFor();
  await page.locator(".study-copy").getByText("连接持续期间，链路预留带宽。").waitFor();
  await click("对照课件");
  assert.equal(tasks.view(scope).progress, undefined);
  assert.equal(requests.length, 6);
  const book = tasks.view(scope);
  const last = book.parts.at(-1);
  tasks.books.edit(scope, last.id, last.version, {
    title: last.title,
    text: last.text + "\n\n" + longText("交换"),
  });
  notify("file:" + doc.id);
  await page.getByText("第 80 段，交换", { exact: false }).waitFor();
  const tabs = page.locator(".side-tabs");
  const switchTo = (label) => tabs.getByRole("button", { name: label, exact: true }).click();
  const selectChat = async (i) => {
    await page.locator(".chat-title").click();
    await page.locator(".history-select").filter({ hasText: conversations[i].title }).click();
    await page.locator("#message-" + replies[i][0].id).waitFor();
  };
  const study = ".study-scroll:has(.study-paper)",
    chat = ".chat-scroll";
  const scrollTo = async (selector, y) => {
    await page.locator(selector).evaluate((el, y) => {
      el.scrollTop = y;
    }, y);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  };
  const check = async (selector, y) => {
    await page.locator(selector).waitFor();
    await page.waitForTimeout(250);
    const actual = await page.locator(selector).evaluate((el) => ({
      top: el.scrollTop,
      width: el.clientWidth,
      height: el.scrollHeight,
      key: el.dataset.position,
      position: localStorage.getItem(el.dataset.position),
      block: [...el.querySelectorAll(".answer > p")]
        .find((n) => n.getBoundingClientRect().bottom > el.getBoundingClientRect().top)
        ?.textContent?.slice(0, 24),
    }));
    assert.ok(
      Math.abs(actual.top - y) < 4,
      "expected " + y + " in " + selector + " got " + JSON.stringify(actual),
    );
  };
  await scrollTo(study, 1470);
  await switchTo("对话");
  await selectChat(0);
  await scrollTo(chat, 980);
  await switchTo("笔记");
  await check(study, 1470);
  await switchTo("对话");
  await check(chat, 980);
  await selectChat(1);
  await scrollTo(chat, 525);
  await page.evaluate(() => {
    window.loadingFlashes = [];
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (/正在打开笔记|正在打开会话/.test(node.textContent))
            window.loadingFlashes.push(node.textContent.slice(0, 40));
    }).observe(document.querySelector(".chat-region"), { subtree: true, childList: true });
  });
  await selectChat(0);
  await check(chat, 980);
  await selectChat(1);
  await check(chat, 525);
  await switchTo("笔记");
  await check(study, 1470);
  assert.deepEqual(await page.evaluate(() => window.loadingFlashes), []);
  await page.getByRole("button", { name: "课件", exact: true }).first().click();
  const openFile = async (file) => page.locator(".sidebar-files button").filter({ hasText: file.name }).click();
  await openFile(otherDoc);
  await page.getByText("另一章的主笔记").waitFor();
  // The last section still has an estimated height on the first click.
  await click("笔记目录");
  await page.locator(".study-contents button").last().click();
  const checkSection = async () => {
    const offset = await page.locator(study).evaluate(async (el) => {
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
      const target = el.querySelector('[data-study-section="layer-5"]');
      return target.getBoundingClientRect().top - el.getBoundingClientRect().top;
    });
    assert.ok(offset >= 0 && offset < 40, "Section offset: " + offset);
  };
  await checkSection();
  await switchTo("对话");
  await switchTo("笔记");
  await checkSection();
  await click("笔记目录");
  assert.equal(await page.locator(".study-contents [aria-current]").textContent(), "分层 5");
  await click("笔记目录");
  await scrollTo(study, 714);
  await page.evaluate(() => {
    window.loadingFlashes = [];
  });
  await openFile(doc);
  await check(study, 1470);
  await openFile(otherDoc);
  await check(study, 714);
  await openFile(doc);
  await check(study, 1470);
  await switchTo("对话");
  await check(chat, 525);
  assert.deepEqual(await page.evaluate(() => window.loadingFlashes), []);
  // A new answer arriving while the tab is hidden must not move the bookmark.
  await page.locator(".jump-latest").click();
  const previousEnd = await page.locator(chat).evaluate((el) => el.scrollTop);
  await switchTo("笔记");
  replies[1] = [
    ...replies[1],
    { ...replies[1][0], id: randomUUID(), question: "新回答", answer: longText("新内容") },
  ];
  events.emit("conversation:1");
  await page.locator("#message-" + replies[1][1].id).waitFor({ state: "attached" });
  await switchTo("对话");
  await check(chat, previousEnd);
  await page.locator(".jump-latest").waitFor();
  await switchTo("笔记");
  const pick = async (locator) => {
    await locator.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const rect = await locator.boundingBox();
    assert.ok(rect);
    await page.mouse.move(rect.x + 1, rect.y + 5);
    await page.mouse.down();
    await page.mouse.move(rect.x + 160, rect.y + 21, { steps: 6 });
    await page.mouse.up();
    await page.getByRole("button", { name: "弹窗解释" }).waitFor();
    await page.getByLabel("解释补充要求").fill("为什么？");
  };
  const line = page.locator(".study-part .study-copy p").filter({ hasText: "第 12 段，交换" });
  await click("选字");
  await pick(line);
  await click("引用到对话");
  await page.locator(".reference-card").first().waitFor();
  assert.match(references[0].selection.text, /交换/);
  assert.equal(references[0].selection.page, 2);
  assert.equal(references[0].conversationId, conversations[1].id);
  await switchTo("笔记");
  await click("展开笔记");
  await page.keyboard.press("b");
  await page.locator('.study-paper[data-mode="box"]').waitFor();
  await pick(line);
  await click("引用到对话");
  await page.locator(".reference-card").nth(1).waitFor();
  assert.match(references[1].selection.text, /交换/);
  assert.equal(references[1].selection.documentId, doc.id);
  await switchTo("笔记");
  await scrollTo(study, 0);
  await page.setViewportSize({ width: 412, height: 800 });
  await page.locator(".mobile-reading-tabs").getByText("笔记").click();
  await page.locator(".study-clip").waitFor();
  await shot("narrow");
  assert.ok(await page.locator(".study").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await click("我的摘录");
  await page.locator(".note-list-item").first().waitFor();
  const excerpt = page.locator(".note-list-item").filter({ hasText: "长摘录" });
  await excerpt.click();
  await scrollTo(".note-body", 480);
  await click("返回笔记列表");
  await excerpt.click();
  await check(".note-body", 480);
  await click("预览");
  await scrollTo(".note-editor", 675);
  await click("返回笔记列表");
  await excerpt.click();
  await check(".note-editor", 675);
  await pick(page.locator(".note-preview p").filter({ hasText: "第 25 段，摘录" }));
  await click("引用到对话");
  await page.locator(".reference-card").nth(2).waitFor();
  assert.match(references[2].selection.text, /摘录/);
  await page.locator(".mobile-reading-tabs").getByText("笔记").click();
  await pick(page.locator(".note-crop"));
  await click("引用到对话");
  await page.locator(".reference-card").nth(3).waitFor();
  const crop = references[3].selection;
  assert.equal(crop.kind, "rectangle");
  assert.equal(crop.page, 3);
  assert.ok(crop.rect.every((n, i) => Math.abs(n - [11, 99, 170, 115][i]) < 2));
  assert.equal(requests.length, 6);
  assert.deepEqual(errors, []);
  console.log("Study reader flow passed");
} catch (error) {
  if (page) console.error((await page.locator("body").innerText()).slice(-140));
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
