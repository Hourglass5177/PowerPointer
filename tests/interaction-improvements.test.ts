import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { differences, applyChanges } from "../shared/live-delta.ts";
import { DraftStore } from "../shared/drafts.ts";
import { defaultEffort, effortLabel } from "../shared/ai.ts";
import { Store } from "../server/store.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

test("incremental snapshots preserve unchanged identities and append streamed text", () => {
 const old = {sessions:[{id:"a",draft:"old"}], turns:[{id:"t",answer:"a".repeat(500)}], empty:true};
 const next = {...old, turns:[{id:"t",answer:"a".repeat(500)+"中文"}]};
 const changes = differences(old,next); assert.ok(changes.some(c=>c.append === "中文"));
 const result = applyChanges(old,changes); assert.deepEqual(result,next); assert.equal(result.sessions,old.sessions);
 const removed = {sessions:[],turns:[]}; assert.deepEqual(applyChanges(next,differences(next,removed)),removed);
 assert.deepEqual(differences(next,next),[]);
});
test("new chats inherit settings without question or selection and history stays independent", () => {
 const memory = new Map<string,string>(); const storage = {getItem:(k:string)=>memory.get(k)||null,setItem:(k:string,v:string)=>{memory.set(k,v);}};
 const drafts = new DraftStore(storage);
 drafts.update("history",{model:"astra",connectionId:"codex",reasoningEffort:"xhigh",answerLength:"detailed",question:"私有问题",selectedText:"选区"});
 const fresh = new DraftStore(storage).get("lecture-draft-v2-course-new:next");
 assert.equal(fresh.model,"astra"); assert.equal(fresh.reasoningEffort,"xhigh"); assert.equal(fresh.answerLength,"detailed"); assert.equal(fresh.question,"");assert.equal(fresh.selectedText,"");
 drafts.update("another",{model:"sol"}); assert.equal(drafts.get("history").model,"astra");
});
test("high is default only when supported; effort labels preserve machine values",()=>{
 const model = {defaultReasoningEffort:"low",supportedReasoningEfforts:["low","high"].map(reasoningEffort=>({reasoningEffort,description:""}))};
 assert.equal(defaultEffort(model),"high"); assert.equal(defaultEffort({...model,supportedReasoningEfforts:[]}),"low");
 assert.deepEqual(["low","medium","high","xhigh","max","ultra"].map(effortLabel),["轻度","中","高","极高","最高","Ultra"]);
});
test("historical references recover exact records within allowed documents",()=>{
 const dir=mkdtempSync(path.join(tmpdir(),"pointer-sources-"));const store=new Store(dir);
 try {
  store.put("knowledgeSession",{id:"k",turns:[{sources:[{id:"actual",documentId:"doc",page:2,text:"原文"},{id:"outside",documentId:"other",page:1,text:"其他课程"}]}]});
  const turn:any={answer:"[来源](source:actual) [外部](source:outside) [虚构](source:fake)",snapshot:{documentId:"doc",documentIds:["doc"],sources:[]}};
  const resolved=store.restoreSources(turn); assert.deepEqual(resolved.toolSources?.map(s=>s.id),["actual"]); assert.equal(resolved.toolSources?.[0].deleted,true);
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test("page citations without saved source records require matching content fingerprints",()=>{
 const dir=mkdtempSync(path.join(tmpdir(),"pointer-source-page-")); const store=new Store(dir);
 try {
  const doc="abcdef1234567890", text="Notation Variable Terminal Production Rules";
  store.put("document",{id:doc,name:"正则文法",pages:68});store.page(doc,7,text);
  const id=`course-${doc.slice(0,12)}-p7-${createHash("sha256").update(text).digest("hex").slice(0,8)}`;
  const make=(source:string,allowed=[doc]):any=>({answer:`[第7页](source:${source})`,snapshot:{documentId:doc,documentIds:allowed,sources:[]}});
  assert.equal(store.restoreSources(make(id)).toolSources?.[0].page,7);
  assert.equal(store.restoreSources(make(id)).toolSources?.[0].text,text);
  assert.equal(store.restoreSources(make(id.replace(/.{8}$/, "00000000"))).toolSources,undefined);
  assert.equal(store.restoreSources(make(id,["other"])).toolSources,undefined);
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
