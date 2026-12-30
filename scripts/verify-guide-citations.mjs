import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

// Run after building. All HTTP and live data come from this fixture.
const dist = path.resolve(import.meta.dirname, "../dist");
const executablePath = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find((p) => p && existsSync(p));
const doc = {
  id: "a".repeat(64),
  name: "第一章.pdf",
  pages: 10,
  page: 1,
  rotation: 0,
  zoom: 1,
  indexStatus: "ready",
};
const course = {
  knowledgeRevisionId: "v1",
  id: "course",
  name: "测试课程",
  documentIds: [doc.id],
  selectedDocumentIds: [doc.id],
  files: [],
  changes: [],
};
const chat = {
  guideRevisionId: "v1",
  id: "chat",
  courseId: course.id,
  documentId: doc.id,
  kind: "guide",
  title: "导读",
  createdAt: new Date().toISOString(),
};
const source = { id: "example", documentId: doc.id, documentName: doc.name, page: 8, text: "页内文字" };
const turn = {
  id: "turn",
  conversationId: chat.id,
  state: "completed",
  answer: "[出处](source:example)",
  snapshot: { sources: [source] },
};
const revision = {
  id: "v1",
  kind: "guide",
  createdAt: chat.createdAt,
  courseId: course.id,
  state: "completed",
  summary: "## 学习总览\n\n可以在总览中选择文字并提问。 [讲义](source:example)",
  documentIds: [doc.id],
  frameworkSources: [source],
  pages: [],
  chapters: [],
  total: 10,
  settings: {},
};
const models = ["base", "advanced"].map((model) => ({
  model, connectionId: "codex", displayName: "测试模型 " + model, isDefault: model === "base",
  defaultReasoningEffort: "high",
  supportedReasoningEfforts: ["low", "high"].map((reasoningEffort) => ({ reasoningEffort, description: "" })),
}));
const history = {
  ...chat, id: "discussion", kind: "chat", title: "什么是请求分页？", turnCount: 2,
  documents: [{ id: doc.id, name: doc.name, page: 8 }, { id: "deleted", name: "补充资料.pdf", page: 3 }],
};
const browser = await chromium.launch({ headless: true, executablePath });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const generations = [];
  let revisions = [revision];
  let refresh, progress;
  await page.routeWebSocket("**/api/live", (socket) =>
    socket.onMessage((message) => {
      const { type, id, channel } = JSON.parse(message);
      if (type === "subscribe" && channel === "/api/reading/events")
        progress = (knowledge) => socket.send(JSON.stringify({ id, data: { sessions: [], turns: [], knowledge } }));
      if (type === "subscribe" && channel === "/api/ai/events")
        socket.send(JSON.stringify({ id, data: { changedAt: Date.now() } }));
      if (type === "subscribe" && channel === "/api/conversations/chat/events") {
        refresh = (question) => socket.send(JSON.stringify({ id, data: [{ ...turn, question }] }));
        refresh("查看出处");
      }
    }),
  );
  await page.addInitScript(() => {
    localStorage.setItem("pointer-course", "course");
    localStorage.setItem("pointer-guide-completed", "1");
    localStorage.setItem("pointer-workspace-view", "overview");
  });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://guide.test") return route.abort();
    if (url.pathname === "/") return route.fulfill({ path: path.join(dist, "index.html") });
    if (url.pathname.startsWith("/assets/")) return route.fulfill({ path: path.join(dist, url.pathname) });
    if (url.pathname === "/api/courses/course/knowledge" && route.request().method() === "POST") {
      generations.push(route.request().postDataJSON());
      return route.fulfill({ json: revision });
    }
    if (url.pathname === "/api/knowledge/v2/preview") return route.fulfill({ json: revisions[1] });
    if (url.pathname === "/api/knowledge/v2/keep" && route.request().method() === "POST") {
      const kept = { ...revisions[1], state: "completed", review: { ...revisions[1].review, stage: "kept" } };
      revisions = [revision, kept];
      progress([kept]);
      return route.fulfill({ json: kept });
    }
    const data = {
      "/api/bootstrap": { csrf: "test" },
      "/api/auth": { authenticated: true },
      "/api/courses/course/knowledge": revisions,
      "/api/models": models,
      "/api/documents": [doc],
      "/api/courses": [course],
      "/api/conversations": url.searchParams.get("kind") === "guide" ? [chat]
        : url.searchParams.get("view") === "history" ? [history] : [],
      "/api/conversations/discussion/turns": [
        { ...turn, question: "什么是请求分页？", snapshot: { ...turn.snapshot, documentId: doc.id, page: 4 } },
      ],
      "/api/ai/config": {
        connections: [{ id: "codex", name: "Codex", protocol: "codex", enabled: true, models }],
        assistants: [],
        preferences: { favorites: [], recent: [], names: {}, defaultConnectionId: "codex" },
      },
      "/api/ai/guide-presets": [{ id: "exam", name: "速通", settings: {}, images: "auto" }],
    };
    return route.fulfill({ json: data[url.pathname] || [] });
  });
  await page.goto("https://guide.test/");
  await page.locator(".guide-chat-toggle").click();
  const button = page.locator(".guide-dialogue .citation-v2");
  const preview = page.locator(".guide-source-panel");
  await button.hover();
  await page.mouse.down();
  refresh("按下时更新");
  await page.getByText("按下时更新", { exact: true }).waitFor();
  await page.mouse.up();
  await preview.waitFor();
  refresh("打开后更新");
  await preview.getByText("页内文字").waitFor();
  assert.ok(await preview.isVisible());
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "hidden" });
  await page.getByText("打开后更新", { exact: true }).waitFor();
  const composer = page.locator(".guide-composer textarea");
  await composer.fill("未发送的草稿");
  const update = page.getByRole("button", { name: "更新总览", exact: true });
  await update.click();
  const limit = page.getByLabel("审稿轮数", { exact: true });
  assert.equal(await limit.inputValue(), "2");
  await limit.selectOption("3");
  await composer.fill("梳理章节关系");
  await composer.press("Enter");
  await composer.pressSequentially("TCP");
  await update.click();
  await page.locator(".guide-rail").waitFor({ state: "detached" });
  assert.equal(generations.length, 0);
  const chooseModel = page.getByLabel("模型与连接", { exact: true });
  const effort = page.getByLabel("思考强度", { exact: true });
  const web = page.getByRole("checkbox", { name: "联网", exact: true });
  await chooseModel.selectOption("codex::advanced");
  await effort.selectOption("low");
  await web.uncheck();
  await update.click();
  assert.equal(await composer.inputValue(), "梳理章节关系\nTCP");
  assert.equal(await effort.inputValue(), "low");
  assert.equal(await web.isChecked(), false);
  await page.getByRole("button", { name: "返回问答" }).click();
  assert.equal(await composer.inputValue(), "未发送的草稿");
  await page.getByRole("button", { name: "新对话", exact: true }).click();
  assert.equal(await page.locator(".guide-composer [type=submit]").innerText(), "发送");
  await page.getByRole("button", { name: "关闭侧栏" }).click();
  for (const mode of ["选字", "选框"]) {
    await page.getByRole("button", { name: mode, exact: true }).click();
    const text = page.locator(".guide-document .guide-article p").first();
    const rect = await text.boundingBox();
    assert.ok(rect);
    await page.mouse.move(rect.x + 1, rect.y + 5);
    await page.mouse.down();
    await page.mouse.move(rect.x + 150, rect.y + 22, { steps: 5 });
    await page.mouse.up();
    await page.getByRole("button", { name: "引用到对话" }).click();
    assert.match(await page.locator(".guide-quote").innerText(), /总览/);
    await page.getByRole("button", { name: "关闭侧栏" }).click();
  }
  await update.click();
  await page.getByRole("button", { name: "生成新稿" }).click();
  await page.waitForFunction(() => !localStorage.getItem("guide-draft:generate:course"));
  assert.equal(generations.length, 1);
  assert.equal(generations[0].learnerRequest, "梳理章节关系\nTCP");
  assert.equal(generations[0].model, "advanced");
  assert.equal(generations[0].reviewLimit, 3);
  assert.equal(generations[0].reasoningEffort, "low");
  assert.equal(generations[0].webSearch, false);
  assert.equal(generations[0].presetId, "exam");
  revisions = [];
  await page.reload();
  await page.locator(".guide-start .guide-setup").waitFor();
  await page.waitForFunction(() => document.querySelector('.guide-setup [aria-label="模型与连接"]')?.value === "codex::advanced");
  assert.equal(await effort.inputValue(), "low");
  assert.equal(await web.isChecked(), false);
  assert.equal(await limit.inputValue(), "3");
  await limit.selectOption("0");
  await composer.fill("先解释基本概念");
  await composer.press("Control+Enter");
  await page.waitForFunction(() => !localStorage.getItem("guide-draft:generate:course"));
  assert.equal(generations.length, 2);
  assert.equal(generations[1].learnerRequest, "先解释基本概念");
  assert.equal(generations[1].reviewLimit, 0);
  const draft = {
    ...revision, id: "v2", state: "building", phase: "reviewing", publication: "draft", baseRevisionId: "v1",
    review: { stage: "focused", draftKey: "guide", limit: 2, rounds: [{ reasons: ["补充网络分层的定义"], lines: [2] }] },
    summary: "## 分层与封装\n\n草稿中的正文。 [讲义](source:example)",
    updatedAt: new Date().toISOString(), createdAt: new Date().toISOString(), analyzedDocumentIds: [doc.id],
  };
  const writing = { ...draft, phase: "synthesizing", summary: "", review: undefined, resultVersion: 10 };
  revisions = [revision, writing];
  progress([{ ...writing, guideProgress: { completed: 1, indexed: 1, reused: 0, active: [] } }]);
  await page.locator(".guide-running").waitFor();
  await page.locator(".guide-chat-toggle").waitFor();
  revisions = [revision, { ...draft, resultVersion: 11 }];
  const previewed = page.waitForResponse("**/api/knowledge/v2/preview");
  progress([{ ...draft, resultVersion: 11, guideProgress: { review: draft.review, completed: 1, indexed: 1, reused: 0, active: [] } }]);
  await previewed;
  const running = page.locator(".guide-running");
  await running.filter({ hasText: "复核修改" }).click();
  await page.locator(".guide-review-log summary").click();
  await page.getByText("补充网络分层的定义").waitFor();
  await page.locator(".guide-rail").getByRole("button", { name: "预览草稿" }).click();
  await page.locator(".guide-document").getByText(/草稿中的正文/).waitFor();
  await page.getByRole("button", { name: "返回当前稿" }).click();
  await page.locator(".guide-head .guide-preview-button").click();
  await page.getByRole("button", { name: "结束审稿并保留" }).click();
  await page.getByRole("button", { name: "采用完整草稿" }).waitFor();
  assert.equal(generations.length, 2);
  await page.getByRole("button", { name: "历史", exact: true }).click();
  const row = page.locator(".library-history-row");
  await row.getByText(doc.name, { exact: true }).waitFor();
  assert.ok(await row.getByText("第 8 页", { exact: true }).isVisible());
  assert.ok(await row.getByRole("button", { name: /补充资料/ }).isDisabled());
  await row.locator(".history-summary").click();
  await page.locator(".history-view").getByText("第 4 页", { exact: true }).waitFor();
  const jump = page.waitForRequest((req) => req.method() === "PATCH" && req.url().endsWith("/documents/" + doc.id));
  await page.locator(".history-view .history-file").click();
  assert.equal((await jump).postDataJSON().page, 4);
} finally {
  await browser.close();
}
