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
const browser = await chromium.launch({ headless: true, executablePath });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  let refresh;
  await page.routeWebSocket("**/api/live", (socket) =>
    socket.onMessage((message) => {
      const { type, id, channel } = JSON.parse(message);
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
    const data = {
      "/api/bootstrap": { csrf: "test" },
      "/api/auth": { authenticated: true },
      "/api/courses/course/knowledge": [revision],
      "/api/documents": [doc],
      "/api/courses": [course],
      "/api/conversations": url.searchParams.get("kind") === "guide" ? [chat] : [],
      "/api/ai/config": { connections: [], assistants: [], preferences: { favorites: [], recent: [] } },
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
  await page.getByRole("button", { name: "更新总览", exact: true }).click();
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
} finally {
  await browser.close();
}
