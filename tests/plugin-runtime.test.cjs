const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  BiliLoader, handlers, PluginMainLoader, readConfig, resolveDependencies,
  loadPluginsIfEnabled, fixture, clientFrame, mockMain, startPreloads,
} = require("./helpers.cjs");

test("管理操作仅限主界面，播放窗口和子帧不能读写框架配置", async () => {
  const index = clientFrame("index.html");
  const player = clientFrame("player.html");
  assert.equal((await index.runtime.management.config.read()).enabled, true);
  assert.equal(player.runtime.management, null);
  assert.equal(handlers.has("BiliLoader.BiliLoader.api"), false);
  for (const method of ["readConfig", "patchConfig", "listPlugins", "relaunch"]) {
    await assert.rejects(player.ipc.invoke("BiliLoader.manage", method, []), /无效的管理请求/);
  }
  await assert.rejects(index.ipc.invoke("BiliLoader.manage", "writeConfig", []), /未知的管理方法/);
  index.event.senderFrame = { ...index.event.senderFrame };
  assert.equal(index.ipc.sendSync("BiliLoader.bootstrap"), null);
  await assert.rejects(index.runtime.management.listPlugins(), /非受信任/);
});

test("插件配置与 IPC 绑定到自身，停止后拒绝旧引用并解除订阅", async t => {
  mockMain(t);
  for (const id of ["first", "second"]) {
    const dir = path.join(BiliLoader.path.plugins, id);
    fixture(dir, id, "1.0.0", { injects: { main: "main.js", renderer: "renderer.js" } });
    fs.writeFileSync(path.join(dir, "main.js"), `
      exports.onActivate = ctx => ctx.ipc.handle("enabled", () => ctx.config.get("enabled"));
      exports.onBiliAppReady = (_, ctx) => {
        if (ctx.pluginId === "first") throw new Error("ready failed");
      };
    `);
  }
  loadPluginsIfEnabled();
  const loader = new PluginMainLoader();
  loader.initialize();
  const { runtime, ipc } = clientFrame("player.html");
  const first = runtime.pluginBindings("first", new AbortController().signal);
  const second = runtime.pluginBindings("second", new AbortController().signal);
  const seen = [];
  first.config.onChange(value => seen.push(value));
  await first.config.patch({ enabled: true });
  await second.config.patch({ enabled: false });
  assert.equal(await first.ipc.invoke("enabled"), true);
  assert.equal(await second.ipc.invoke("enabled"), false);
  for (const id of ["", null, "missing"]) {
    await assert.rejects(ipc.invoke("BiliLoader.patchPluginConfig", id, {}), /未激活/);
    await assert.rejects(ipc.invoke("BiliLoader.rendererConfig", id), /未激活/);
  }
  assert.match(ipc.sendSync("BiliLoader.preloadConfig", "first").error, /缺少入口/);
  loader.onBiliAppReady({});
  ipc.emit("BiliLoader.configChanged", {}, "first", { enabled: false });
  assert.deepEqual(seen, [{ enabled: true }]);
  assert.throws(() => first.ipc.invoke("enabled"), /已停止/);
  assert.throws(() => first.config.patch({}), /已停止/);
  await assert.rejects(ipc.invoke("BiliLoader.rendererConfig", "first"), /未激活/);
  assert.deepEqual(await second.config.read(), { enabled: false });
});

function preloadPlugin(id, code, { dependencies = [], pageScript } = {}) {
  const dir = path.join(BiliLoader.path.plugins, id);
  const injects = { preload: "preload.js" };
  if (pageScript) injects.pageScripts = ["page.js"];
  fixture(dir, id, "1.0.0", { dependencies, injects });
  fs.writeFileSync(path.join(dir, "preload.js"), code);
  if (pageScript) fs.writeFileSync(path.join(dir, "page.js"), pageScript);
}

test("Preload 各自使用独立的全局对象，停止时移除本插件样式", async t => {
  for (const id of ["left", "right"]) {
    preloadPlugin(id, `
      if (globalThis.started || typeof require !== "undefined") throw new Error("共享了执行环境");
      globalThis.started = true;
      ctx.insertCSS(ctx.pluginId);
      await ctx.config.set("owner", ctx.pluginId);
    `);
  }
  loadPluginsIfEnabled();
  const { jobs, styles, ipc, page } = await startPreloads(t);
  for (const [id, job] of jobs) {
    assert.equal(await job, null);
    assert.equal(readConfig(id).owner, id);
  }
  assert.deepEqual(styles, new Set(["left", "right"]));
  ipc.emit("BiliLoader.pluginsStopped", {}, ["left"]);
  assert.deepEqual(styles, new Set(["right"]));
  page.dispatchEvent(new Event("pagehide"));
  assert.equal(styles.size, 0);
});

test("挂起的 Preload 只阻塞依赖方，停止时立即释放", async t => {
  const code = "ctx.insertCSS(ctx.pluginId);";
  preloadPlugin("a-slow", code + "await new Promise(() => {});");
  preloadPlugin("child", code, { dependencies: ["a-slow"] });
  preloadPlugin("other", code);
  loadPluginsIfEnabled();
  const { jobs, styles, ipc } = await startPreloads(t);
  assert.equal(await jobs.get("other"), null);
  assert.deepEqual(styles, new Set(["a-slow", "other"]));
  ipc.emit("BiliLoader.pluginsStopped", {}, ["child", "a-slow"]);
  assert.match(await jobs.get("a-slow"), /已停止/);
  assert.match(await jobs.get("child"), /已停止/);
  assert.deepEqual(styles, new Set(["other"]));
});

test("页面脚本失败后清理样式并阻止依赖插件的预加载和页面脚本", async t => {
  const code = "ctx.insertCSS(ctx.pluginId);";
  preloadPlugin("base", code, { pageScript: 'throw new Error("script failed");' });
  preloadPlugin("dependent", code, { dependencies: ["base"], pageScript: "window.dependent = true;" });
  preloadPlugin("separate", code, { pageScript: "window.separate = true;" });
  loadPluginsIfEnabled();
  t.mock.method(console, "error", () => {});
  const { jobs, styles, worlds } = await startPreloads(t);
  assert.match(await jobs.get("base"), /script failed/);
  assert.match(await jobs.get("dependent"), /依赖.*base/);
  assert.equal(await jobs.get("separate"), null);
  assert.equal(worlds.get(0).window.separate, true);
  assert.equal(worlds.get(0).window.dependent, undefined);
  assert.deepEqual(styles, new Set(["separate"]));
});

test("客户端就绪或窗口创建失败后注销 IPC 和后续钩子", async t => {
  mockMain(t);
  const events = [];
  global.recordPluginEvent = value => events.push(value);
  for (const id of ["ready", "window", "other"]) {
    const dir = path.join(BiliLoader.path.plugins, id);
    fixture(dir, id, "1.0.0", { injects: { main: "main.js" } });
    fs.writeFileSync(path.join(dir, "main.js"), `
      exports.onActivate = ctx => ctx.ipc.handle("test", () => true);
      exports.onBiliAppReady = (_, ctx) => {
        if (ctx.pluginId === "ready") throw new Error("ready failed");
      };
      exports.onBrowserWindowCreated = async (_, ctx) => {
        recordPluginEvent(ctx.pluginId);
        if (ctx.pluginId === "window") throw new Error("window failed");
      };
    `);
  }
  loadPluginsIfEnabled();
  const loader = new PluginMainLoader();
  loader.initialize();
  loader.onBiliAppReady({});
  const win = { webContents: { session: {} } };
  loader.onBrowserWindowCreated(win);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events.sort(), ["other", "window"]);
  events.length = 0;
  loader.onBrowserWindowCreated(win);
  assert.deepEqual(events, ["other"]);
  for (const id of ["ready", "window", "other"]) {
    assert.equal(handlers.has("BiliLoader.plugin." + id), id === "other");
  }
});

test("异步激活失败时逆序释放依赖链，保留无关插件和客户端网络监听", async t => {
  const app = mockMain(t);
  const events = [];
  const pluginChannels = () => [...handlers.keys()].filter(key => key.startsWith("BiliLoader.plugin."));
  global.recordPluginEvent = value => events.push(value);
  const dependencies = { base: [], bridge: ["base"], child: ["bridge"], other: [] };
  for (const [id, deps] of Object.entries(dependencies)) {
    const dir = path.join(BiliLoader.path.plugins, id);
    fixture(dir, id, "1.0.0", { dependencies: deps, injects: id === "bridge" ? {} : { main: "main.js" } });
    fs.writeFileSync(path.join(dir, "main.js"), `
      exports.onActivate = async ctx => {
        ctx.ipc.handle("test", () => true);
        ctx.onDispose(() => recordPluginEvent("dispose " + ctx.pluginId));
        if (ctx.pluginId === "base") {
          ctx.webRequest.addRule({ patterns: ["<all_urls>"], enabled: () => true, handler: () => {} });
          throw new Error("activation failed");
        }
      };
      exports.onBiliAppReady = (app, ctx) => recordPluginEvent("ready " + ctx.pluginId);
    `);
  }
  loadPluginsIfEnabled();
  const stopped = [];
  const { runtime } = clientFrame("index.html");
  const unsubscribe = runtime.onPluginsStopped(ids => stopped.push(...ids));
  const loader = new PluginMainLoader();
  loader.initialize();
  let listener;
  const original = (...args) => { listener = args.at(-1); };
  const webRequest = { onBeforeRequest: original };
  loader.onBrowserWindowCreated({ webContents: { session: { webRequest } } });
  const client = () => {};
  webRequest.onBeforeRequest(client);
  await new Promise(resolve => setImmediate(resolve));
  unsubscribe();
  assert.deepEqual(stopped, ["child", "bridge", "base"]);
  loader.onBiliAppReady({});
  assert.match(BiliLoader.pluginErrors.base, /activation failed/);
  assert.match(BiliLoader.pluginErrors.bridge, /base/);
  assert.match(BiliLoader.pluginErrors.child, /bridge/);
  assert.deepEqual(pluginChannels(), ["BiliLoader.plugin.other"]);
  assert.equal(webRequest.onBeforeRequest, original);
  assert.equal(listener, client);
  assert.deepEqual(events, ["dispose child", "dispose base", "ready other"]);
  app.emit("will-quit");
  assert.deepEqual(pluginChannels(), []);
  assert.deepEqual(events, ["dispose child", "dispose base", "ready other", "dispose other"]);
});

test("数字 ID 按依赖顺序加载，循环、缺失和禁用依赖阻止激活", () => {
  const plugin = (...dependencies) => ({ manifest: { dependencies } });
  const { order, errors } = resolveDependencies({
    1: plugin("2"), 2: plugin(), a: plugin("b"), b: plugin("a"),
    c: plugin("a"), d: plugin("missing"), e: plugin("off"), off: plugin(),
  }, new Set(["off"]));
  assert.deepEqual(order, ["2", "1"]);
  assert.deepEqual([...errors.keys()].sort(), ["a", "b", "c", "d", "e"]);
});

async function startRenderer(t, ids) {
  const { PluginRendererLoader } = await import("../packages/core/src/plugin_loader/renderer.js");
  const events = {};
  for (const id of ids) {
    events[id] = [];
    const dir = path.join(BiliLoader.path.plugins, id);
    fixture(dir, id, "1.0.0");
    fs.writeFileSync(path.join(dir, "renderer.js"), `
      export function onReady(ctx) {
        recordPluginEvent(ctx.pluginId, "ready");
        ctx.onDispose(() => recordPluginEvent(ctx.pluginId, "dispose"));
      }
      export function onPageLoaded(url, ctx) {
        recordPluginEvent(ctx.pluginId, "load " + url);
        ctx.onDispose(() => recordPluginEvent(ctx.pluginId, "cleanup " + url));
      }
      export function onPageUnloaded(url, ctx) {
        recordPluginEvent(ctx.pluginId, "unload " + url);
      }
    `);
  }
  global.recordPluginEvent = (id, event) => events[id].push(event);
  t.after(() => { delete global.recordPluginEvent; });
  loadPluginsIfEnabled();
  const { runtime, ipc } = await startPreloads(t);
  const loader = new PluginRendererLoader();
  await loader.initialize(runtime.plugins, runtime.onPluginsStopped);
  let current;
  function navigate(url) {
    current?.abort();
    current = new AbortController();
    return loader.navigate({ url, signal: current.signal });
  }
  return { events, navigate, ipc, loader };
}

test("停止插件释放其页面和生命周期，其他插件继续导航", async t => {
  const { navigate, events, ipc, loader } = await startRenderer(t, ["late", "healthy"]);
  await navigate("A");
  ipc.emit("BiliLoader.pluginsStopped", {}, ["late"]);
  assert.deepEqual(events.late, ["ready", "load A", "cleanup A", "dispose"]);
  assert.deepEqual(events.healthy, ["ready", "load A"]);
  await navigate("B");
  loader.dispose();
  assert.deepEqual(events.late, ["ready", "load A", "cleanup A", "dispose"]);
  assert.deepEqual(events.healthy, ["ready", "load A", "cleanup A", "unload A", "load B", "cleanup B", "dispose"]);
});

test("快速导航只卸载一次，并取消已经过期的页面", async t => {
  const { navigate, events, loader } = await startRenderer(t, ["demo"]);
  await navigate("A");
  await Promise.all([navigate("B"), navigate("C")]);
  assert.deepEqual(events.demo, ["ready", "load A", "cleanup A", "unload A", "load C"]);
  loader.dispose();
});
