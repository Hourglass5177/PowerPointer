import test from "node:test";
import assert from "node:assert/strict";
import { retryAI } from "../server/ai-retry.ts";
import { aiFailure, aiErrorMessage } from "../shared/ai-errors.ts";

test("仅临时故障允许重试，历史英文错误转为中文", async () => {
  for (const message of ["workspace routing discovery timed out", "Codex 请求超时：thread/start", "HTTP 429", "HTTP 503", "connection lost after completion", "ECONNRESET", "模型响应流提前断开"]) assert.equal(aiFailure(Error(message)).retryable, true, message);
  for (const message of ["HTTP 401", "HTTP 403", "HTTP 400", "HTTP 429 insufficient_quota", "input too large", "检测到未授权的工具，已停止 AI。", "模型输出未完成或拒绝了请求"]) {
    let calls = 0;
    await assert.rejects(retryAI(async () => { calls++; throw Error(message); }, new AbortController().signal, () => {}, { wait: async () => { assert.fail("不得重试"); } }));
    assert.equal(calls, 1, message);
  }
  assert.equal(aiErrorMessage("Error: workspace routing discovery timed out"), "Codex 建立分析会话超时。");
});

test("退避有随机错峰且保留次数上限", async () => {
  for (const random of [0, 1]) {
    const waits: number[] = []; let calls = 0;
    await assert.rejects(retryAI(async () => { calls++; throw Error("timeout"); }, new AbortController().signal, () => {}, { random: () => random, wait: async ms => { waits.push(ms); } }), /自动重试 4 次后仍未恢复/);
    assert.equal(calls, 5);
    assert.deepEqual(waits, [1000, 2000, 4000, 8000].map(ms => ms * (random ? 1.2 : .8)));
  }
});

test("真实退避定时器可立即取消，预先取消时不调用模型", async () => {
  const controller = new AbortController(); let calls = 0;
  const run = retryAI(async () => { calls++; throw Error("timeout"); }, controller.signal, status => { if (status) controller.abort(); });
  await assert.rejects(run, { name: "AbortError" }); assert.equal(calls, 1);
  await assert.rejects(retryAI(async () => { assert.fail("取消后不发送"); }, controller.signal, () => {}), { name: "AbortError" });
});
