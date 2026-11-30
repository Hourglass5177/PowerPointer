import test from "node:test";
import assert from "node:assert/strict";
import { Codex } from "../server/codex.ts";

function worker() {
  const codex = new Codex(process.cwd());
  codex.connect = async () => {};
  const interrupted: string[] = [];
  codex.rpc = async (method, params: any) => {
    if (method === "turn/interrupt") interrupted.push(params.turnId);
    return { turn: { id: "turn-1" } };
  };
  return { codex, interrupted };
}

test("持续返回进度的长任务不会被整轮时限打断", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { codex, interrupted } = worker();
  const result = codex.run("course", "生成总览", [], () => {});
  await Promise.resolve(); await Promise.resolve();
  for (let i = 0; i < 8; i++) {
    t.mock.timers.tick(40000);
    codex.emit("notification", "item/reasoning/textDelta", { threadId: "course", turnId: "turn-1", delta: "分析" });
  }
  codex.emit("notification", "turn/completed", { threadId: "course", turn: { id: "turn-1", status: "completed", items: [{ type: "agentMessage", phase: "final_answer", text: "完整总览" }] } });
  assert.equal((await result).text, "完整总览");
  assert.deepEqual(interrupted, []);
  assert.equal(codex.listenerCount("notification"), 0);
});

test("长时间无输出不会自动中断，仍可接收完成结果", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { codex, interrupted } = worker();
  const result = codex.run("course", "生成总览", [], () => {});
  await Promise.resolve(); await Promise.resolve();
  t.mock.timers.tick(40000);
  codex.emit("notification", "item/agentMessage/delta", { threadId: "another", turnId: "turn-1", delta: "其他任务" });
  codex.emit("notification", "item/agentMessage/delta", { threadId: "course", turnId: "old-turn", delta: "历史" });
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  assert.deepEqual(interrupted, []);
  codex.emit("notification", "turn/completed", { threadId: "course", turn: { id: "turn-1", status: "completed", items: [{ type: "agentMessage", phase: "final_answer", text: "完成" }] } });
  assert.equal((await result).text, "完成");
  assert.equal(codex.listenerCount("notification"), 0);
});

test("模型压缩与处理阶段单独报告，不把推理内容当作回答", async () => {
  const { codex } = worker(), events: any[] = [];
  const result = codex.run("discussion", "解释本页", [], e => events.push(e));
  await Promise.resolve(); await Promise.resolve();
  codex.emit("notification", "item/started", { threadId: "discussion", turnId: "turn-1", item: { type: "contextCompaction" } });
  codex.emit("notification", "item/completed", { threadId: "discussion", turnId: "turn-1", item: { type: "contextCompaction" } });
  codex.emit("notification", "item/reasoning/textDelta", { threadId: "discussion", turnId: "turn-1", delta: "内部分析内容" });
  codex.emit("notification", "turn/completed", { threadId: "discussion", turn: { id: "turn-1", status: "completed", items: [{ type: "agentMessage", phase: "final_answer", text: "本页解释" }] } });
  assert.equal((await result).text, "本页解释");
  assert.ok(events.some(e => e.phase === "compressing")); assert.ok(events.some(e => e.phase === "thinking"));
  assert.ok(events.every(e => e.text !== "内部分析内容"));
});

test("去掉自动等待时限后仍可由用户主动停止", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { codex, interrupted } = worker(), controller = new AbortController();
  const result = codex.run("guide", "修订总览", [], () => {}, controller.signal);
  await Promise.resolve(); await Promise.resolve();
  for (let i = 0; i < 8; i++) t.mock.timers.tick(60000);
  assert.deepEqual(interrupted, []);
  controller.abort();
  codex.emit("notification", "turn/completed", { threadId: "guide", turn: { id: "turn-1", status: "interrupted", items: [] } });
  assert.equal((await result).status, "interrupted");
  assert.deepEqual(interrupted, ["turn-1"]);
});
