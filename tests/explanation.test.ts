import test from "node:test";
import assert from "node:assert/strict";
import { explanationQuestion, firstExplanationQuestion, readExplanationSettings, explanationSettingsKey } from "../shared/explanation.ts";

test("首问显示右键输入的原文，只去掉与当前选区完全匹配的自动提示", () => {
  for (const text of ["", "码元\n\n补充要求：课件文字"]) {
    const selection = { text };
    const prompt = "这里为什么乘以 2？\n补充要求：保留公式";
    const full = explanationQuestion(selection, prompt);
    assert.equal(firstExplanationQuestion(selection, full), prompt);
    assert.equal(firstExplanationQuestion(selection, explanationQuestion(selection)), explanationQuestion(selection));
    assert.equal(firstExplanationQuestion(selection, prompt), prompt);
    assert.equal(firstExplanationQuestion({ text: "另一个选区" }, full), full);
  }
});

test("explanation request retains selection and appends optional instructions",()=>{
 assert.equal(explanationQuestion({text:"名词 → cat"}),"请解释“名词 → cat”。");
 assert.equal(explanationQuestion({text:"名词 → cat"},"  用一个例子解释\n逐步讲解  "),"请解释“名词 → cat”。\n\n补充要求：用一个例子解释\n逐步讲解");
 assert.equal(explanationQuestion({text:""},"分析图像"),"请解释这个选框区域。\n\n补充要求：分析图像");
});
test("explanation preferences are separate and preserve explicit off values",()=>{
 const saved={model:"astra",connectionId:"codex",reasoningEffort:"xhigh",webSearch:false,agentTools:true,textOnly:false,assistantId:"explain",prompt:"do not inherit",question:"private"};
 let accessed="";const result=readExplanationSettings({getItem:key=>{accessed=key;return JSON.stringify(saved);}});
 assert.equal(accessed,explanationSettingsKey);assert.equal(result?.model,"astra");assert.equal(result?.webSearch,false);assert.equal(result?.textOnly,false);assert.ok(!("prompt" in result!));assert.ok(!("question" in result!));
 assert.equal(readExplanationSettings({getItem:()=>"broken"}),undefined);
 assert.equal(readExplanationSettings({getItem:()=>JSON.stringify({model:123,webSearch:"yes"})}),undefined);
 for (const deepThinking of [true, false])
   assert.equal(readExplanationSettings({getItem:()=>JSON.stringify({deepThinking})})?.deepThinking,deepThinking);
});
