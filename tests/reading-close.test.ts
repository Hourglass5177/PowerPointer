import test from "node:test";
import assert from "node:assert/strict";
import { ReadingClosures } from "../src/readingClose.ts";

test("close hides a branch synchronously while deletion is pending and deduplicates requests", async () => {
 let finish!: (value:{closed:string[]})=>void, calls=0, updates=0;
 const closed=new Set<string>();const manager=new ReadingClosures(closed,()=>{calls++;return new Promise(resolve=>finish=resolve);},()=>updates++);
 const sessions=[{id:"parent"},{id:"child",parentId:"parent"},{id:"grandchild",parentId:"child"},{id:"other"}];
 const first=manager.close("parent",true,sessions);const second=manager.close("parent",true,sessions);
 assert.deepEqual([...closed],["parent","child","grandchild"]);assert.ok(updates>0);assert.equal(first,second);
 await Promise.resolve();assert.equal(calls,1);finish({closed:["parent","child","grandchild"]});await first;
 assert.equal(manager.jobs.size,0);assert.ok(closed.has("parent"));assert.ok(!closed.has("other"));
});
test("failed deletion stays hidden and survives reload, retry clears only the pending job", async()=>{
 const memory=new Map<string,string>(),storage={getItem:(k:string)=>memory.get(k)||null,setItem:(k:string,v:string)=>{memory.set(k,v);}};
 const closed=new Set<string>(); const manager=new ReadingClosures(closed,async()=>{throw Error("offline");},()=>{},storage);
 await manager.close("window",false,[{id:"window"},{id:"child",parentId:"window"}]);
 assert.ok(closed.has("window"));assert.ok(!closed.has("child"));assert.equal(manager.jobs.get("window")?.error,"offline");
 const reloadedClosed=new Set<string>(); const reloaded=new ReadingClosures(reloadedClosed,async()=>({closed:["window"]}),()=>{},storage);
 assert.ok(reloadedClosed.has("window"));await reloaded.retry("window");assert.equal(reloaded.jobs.size,0);assert.ok(reloadedClosed.has("window"));
});
