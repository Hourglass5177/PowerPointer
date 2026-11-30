import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Codex, CodexConnectionError } from "../server/codex.ts";
import { AIConfig } from "../server/ai-config.ts";
import { Store } from "../server/store.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "pointer-cli-"));
  const clients: Codex[] = [];
  t.after(async () => { await Promise.all(clients.map(c => c.shutdown())); rmSync(dir, { recursive: true, force: true }); });
  const env = { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, PATH: "", CODEX_HOME: dir };
  const install = (name: string, mode = "ready", version = name) => {
    const folder = path.join(dir, name), script = path.join(folder, "server.mjs"), log = path.join(folder, "calls.log");
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "codex.cmd"), '"%dp0%\\server.mjs" %*');
    writeFileSync(path.join(folder, "codex.ps1"), '"$basedir/server.mjs" $args');
    writeFileSync(script, `
      import { appendFileSync } from 'node:fs';
      import { createInterface } from 'node:readline';
      const mode=${JSON.stringify(mode)}, version=${JSON.stringify(version)}, log=${JSON.stringify(log)};
      const args=process.argv.slice(2);
      appendFileSync(log,args[0]+'\\n');
      if(args[0]==='--version') { if(mode==='version-hang') setInterval(()=>{},1000); else {console.log('codex-cli '+version);process.exit(0);} }
      else if(mode==='incompatible') {console.error('Error: config error: invalid type: boolean false, expected struct AgentRoleToml; access_token="private-secret"');process.exit(2);}
      else {
        const features=Object.fromEntries(args.flatMap(a=>/^features\\.(\\w+)=false$/.exec(a)?.slice(1)??[]).map(k=>[k,false]));
        const results={'config/read':{config:{features}},'account/read':{account:mode==='signed-out'?null:{type:'chatgpt',planType:'plus'}},'model/list':{data:[{model:'fixture',displayName:'Fixture',isDefault:true,supportedReasoningEfforts:[],defaultReasoningEffort:''}]},'account/rateLimits/read':{}};
        createInterface({input:process.stdin}).on('line',line=>{
          const m=JSON.parse(line);appendFileSync(log,m.method+'\\n');
          if(mode==='handshake-hang') return;
          if(mode==='model-error'&&m.method==='model/list') {console.log(JSON.stringify({id:m.id,error:{message:'model catalog unavailable'}}));return;}
          if(m.id!==undefined) console.log(JSON.stringify({id:m.id,result:results[m.method]??{}}));
          if(mode==='disconnect'&&m.method==='account/read') setTimeout(()=>process.exit(3),30);
        });
      }
    `);
    return { folder, script, log, shim: path.join(folder, "codex.cmd"), calls: () => readFileSync(log, "utf8").trim().split("\n") };
  };
  const client = (folders: string[], extra: { executable?: string; registered?: string[]; handshakeTimeoutMs?: number; versionTimeoutMs?: number } = {}) => {
    const c = new Codex(dir, { executable: extra.executable }, { storageRoot: path.join(dir, "runtime"), env: { ...env, PATH: folders.join(path.delimiter) }, registeredDirectories: async () => extra.registered || [], handshakeTimeoutMs: extra.handshakeTimeoutMs, versionTimeoutMs: extra.versionTimeoutMs });
    clients.push(c); return c;
  };
  return { dir, install, client };
}

test("自动连接跳过不兼容 npm 和损坏包装脚本，找到注册的桌面版并保留脱敏原因", { skip: process.platform !== "win32" }, async t => {
  const f = fixture(t), old = f.install("old-npm", "incompatible"), good = f.install("desktop");
  const broken = path.join(f.dir, "broken"); mkdirSync(broken); writeFileSync(path.join(broken, "codex.cmd"), '"%dp0%\\missing.mjs"');
  const c = f.client([broken, old.folder], { registered: [good.folder] });
  const status = await c.status();
  assert.equal(status.authenticated, true); assert.equal(status.executablePath, good.shim); assert.equal(status.discoverySource, "windows");
  assert.equal(status.attempts?.length, 2);
  assert.match(status.attempts![1].message, /AgentRoleToml/);
  assert.equal(status.attempts![1].exitCode, 2);
  assert.equal(status.attempts![1].stage, "compatibility");
  assert.doesNotMatch(JSON.stringify(status), /private-secret/);
  assert.equal(old.calls().filter(m => m === "app-server").length, 1);
  assert.equal((await c.models()).length, 1);
  assert.ok(!good.calls().some(m => /^(thread|turn)\//.test(m)));
});

test("成功路径被复用；路径移除后重新发现，且显式重新检测会重新探测失败候选", { skip: process.platform !== "win32" }, async t => {
  const f = fixture(t), old = f.install("old", "incompatible"), good = f.install("good"), next = f.install("next");
  const folders = [old.folder, good.folder, next.folder], first = f.client(folders);
  await first.status(); await first.shutdown();
  const second = f.client(folders); await second.status();
  assert.equal(old.calls().filter(m => m === "app-server").length, 1);
  second.rediscover(); await second.status();
  assert.equal(old.calls().filter(m => m === "app-server").length, 2);
  await second.shutdown(); rmSync(good.folder, { recursive: true, force: true });
  const third = f.client(folders);
  assert.equal((await third.status()).executablePath, next.shim);
});

test("并发连接共用一次握手，失败子进程的迟到退出不破坏新连接", { skip: process.platform !== "win32" }, async t => {
  const f = fixture(t), hang = f.install("hang", "handshake-hang"), good = f.install("good");
  const c = f.client([hang.folder, good.folder], { handshakeTimeoutMs: 500 });
  const result = await Promise.all([c.status(), c.status(), c.models()]);
  assert.equal(result.length, 3);
  assert.equal(good.calls().filter(m => m === "initialize").length, 1);
  assert.equal(c.diagnostics.attempts?.length, 1);
  assert.match(c.diagnostics.attempts![0].message, /超时/);
  assert.equal((await c.status()).authenticated, true);
});

test("版本探测超时后有界回退到下个候选", { skip: process.platform !== "win32" }, async t => {
  const f = fixture(t), hang = f.install("version-hang", "version-hang"), good = f.install("good");
  const c = f.client([hang.folder, good.folder], { versionTimeoutMs: 500 });
  assert.equal((await c.status()).authenticated, true);
  assert.match(c.diagnostics.attempts![0].message, /版本探测超时/);
});

test("显式路径错误不自动切换，全部失败能区分未找到与配置不兼容", { skip: process.platform !== "win32" }, async t => {
  const f = fixture(t), good = f.install("good"), old = f.install("old", "incompatible");
  const manual = f.client([good.folder], { executable: path.join(f.dir, "missing.exe") });
  await assert.rejects(manual.status(), (e: unknown) => e instanceof CodexConnectionError && e.diagnostics.discoveryMode === "manual" && e.diagnostics.failureStage === "discovery");
  await assert.rejects(f.client([]).status(), /找不到 Codex CLI/);
  await assert.rejects(f.client([old.folder]).status(), (e: unknown) => e instanceof CodexConnectionError && e.diagnostics.failureStage === "compatibility" && e.diagnostics.attempts?.length === 1);
});

test("未登录和模型服务失败不轮换安装，模型错误不会变成空列表", { skip: process.platform !== "win32" }, async t => {
  const f = fixture(t), signedOut = f.install("signed-out", "signed-out"), good = f.install("good"), broken = f.install("model-error", "model-error");
  const signed = await f.client([signedOut.folder, good.folder]).status();
  assert.equal(signed.authenticated, false); assert.equal(signed.failureStage, "authentication");
  assert.equal(signed.executablePath, signedOut.shim);
  const c = f.client([broken.folder, good.folder]), store = new Store(path.join(f.dir, "db"));
  try {
    const config = new AIConfig(store, c, () => {});
    await assert.rejects(config.models(), /model catalog unavailable/);
    assert.equal(config.connection().status, "error");
    assert.equal(c.diagnostics.executablePath, broken.shim);
  } finally { store.close(); }
});

test("关闭正在探测的连接后不启动其他候选，下一次连接可以恢复", { skip: process.platform !== "win32" }, async t => {
  const f = fixture(t), slow = f.install("slow", "version-hang"), good = f.install("good");
  const c = f.client([slow.folder, good.folder], { versionTimeoutMs: 200 });
  const pending = c.status(); c.close();
  await assert.rejects(pending);
  c.useExecutable(good.shim);
  assert.equal((await c.status()).authenticated, true);
});
