import test from "node:test";
import assert from "node:assert/strict";
import { ReadingEdits } from "../src/readingEdits.ts";
import { ReadingService } from "../server/reading.ts";
import type { ReadingSession } from "../shared/types.ts";
import type { Store } from "../server/store.ts";

const initial = (): ReadingSession => ({id:"window", contextId:"context", title:"窗口", draft:"", settings:{webSearch:false},
  selection:{id:"selection",kind:"text",documentId:"doc",documentName:"课件",page:1,rotation:0,text:"内容"},
  layout:{x:.2,y:.2,width:400,height:440,minimized:false},createdAt:""});

test("拖动、缩放和最小化的本地修改等到对应版本到达才交回服务器", () => {
  for (const change of [{x:.5,y:.6}, {width:500,height:480}, {minimized:true}]) {
    const edits = new ReadingEdits(), before = initial(), layout = {...before.layout,...change};
    const token = edits.begin(before.id,{layout});
    assert.deepEqual(edits.merge(before).layout,layout);
    edits.acknowledge(token,2);
    assert.deepEqual(edits.merge({...before,revision:1}).layout,layout);
    assert.deepEqual(edits.merge({...before,revision:2,layout}).layout,layout);
    assert.deepEqual(edits.merge({...before,revision:3}).layout,before.layout);
  }
});

test("连续 A-B-A 操作和设置修改不会被较早的响应或相同值快照提前确认", () => {
  const edits = new ReadingEdits(), before = initial(), middle = {...before.layout,x:.6};
  const first = edits.begin(before.id,{layout:middle});
  const latest = edits.begin(before.id,{layout:before.layout});
  const settings = edits.begin(before.id,{settings:{webSearch:true}});
  edits.merge(before);
  edits.acknowledge(first,1);
  assert.deepEqual(edits.merge({...before,layout:middle,revision:1}).layout,before.layout);
  edits.acknowledge(latest,2);
  const result = edits.merge({...before,revision:2});
  assert.equal(result.settings.webSearch,true);
  edits.acknowledge(settings,3);
  assert.equal(edits.merge({...before,revision:3,settings:{webSearch:true}}).settings.webSearch,true);
  assert.equal(edits.merge({...before,revision:4}).settings.webSearch,false);
});

test("快照先于响应、保存失败和关闭清理均不会导致窗口回弹", () => {
  const edits = new ReadingEdits(), before = initial(), layout = {...before.layout,x:.8};
  const token = edits.begin(before.id,{layout});
  const saved = {...before,revision:1,layout};
  assert.deepEqual(edits.merge(saved).layout,layout);
  edits.acknowledge(token,1);
  assert.deepEqual(edits.merge(saved).layout,layout);
  edits.begin(before.id,{layout:{...layout,minimized:true}}); // Save has no successful acknowledgement.
  assert.equal(edits.merge(saved).layout.minimized,true);
  edits.forget(before.id);
  assert.equal(edits.merge(saved).layout.minimized,false);
});

test("旧窗口首次保存从版本 1 开始，后续保存和重建服务继续递增", () => {
  let stored = initial();
  const store = {all:()=>[],get:()=>structuredClone(stored),put:(_kind:string,value:ReadingSession)=>stored=structuredClone(value)} as unknown as Store;
  const service = () => new ReadingService(store,async()=>{},()=>{},()=>{},()=>{});
  assert.equal(service().patch(stored.id,{layout:{...stored.layout,x:.5}}).revision,1);
  assert.equal(service().patch(stored.id,{settings:{webSearch:true}}).revision,2);
  assert.equal(service().patch(stored.id,{draft:"hello"}).revision,3);
  assert.equal(stored.layout.x,.5);
});

test("后台回答更新不会覆盖已移动的布局或重建已关闭窗口", () => {
  let stored: ReadingSession | undefined = initial();
  const store = {all:()=>[],get:()=>structuredClone(stored),put:(_kind:string,value:ReadingSession)=>stored=structuredClone(value)} as unknown as Store;
  const service = new ReadingService(store,async()=>{},()=>{},()=>{},()=>{});
  const saved = service.patch("window",{layout:{...stored.layout,x:.7,minimized:true},settings:{webSearch:true}});
  service.updateRuntime("window",{threadId:"new-thread"});
  assert.deepEqual(stored!.layout,saved.layout);
  assert.deepEqual(stored!.settings,saved.settings);
  assert.equal(stored!.revision,1);
  assert.equal(stored!.contextId,"context");
  assert.equal(stored!.threadId,"new-thread");
  stored=undefined;
  service.updateRuntime("window",{threadId:"late-thread"});
  assert.equal(stored,undefined);
});
