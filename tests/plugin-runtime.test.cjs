const { test, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "bililoader-test-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.BILILOADER_PROFILE = root;

// 只替换 Electron 边界，配置、清单、安装和启动均使用真实文件。
const electron = {
  app: { getAppPath: () => root, isReady: () => true },
  webContents: { getAllWebContents: () => [] },
  ipcMain: { on() {}, handle() {} },
};
const load = Module._load;
let PluginMainLoader;
try {
  Module._load = function (name, ...args) {
    if (name === "electron") return electron;
    if (name.endsWith("clientLog.js")) return { info() {}, error() {}, warn() {} };
    return load.call(this, name, ...args);
  };
  require("../packages/core/src/init/main.js");
  ({ PluginMainLoader } = require("../packages/core/src/plugin_loader/main.js"));
} finally {
  Module._load = load;
}
BiliLoader.path.builtinPlugins = path.join(root, "builtin");
const manager = require("../packages/core/src/plugin_loader/manager.js");
const { resolveDependencies, loadPluginsIfEnabled } = require("../packages/core/src/plugin_loader/manifest.js");

beforeEach(t => {
  const listeners = new Set();
  BiliLoader.api.onPluginsStopped = listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  t.after(() => {
    delete BiliLoader.api.onPluginsStopped;
    assert.equal(listeners.size, 0);
  });
  t.mock.method(electron.webContents, "getAllWebContents", () => [{
    isDestroyed: () => false,
    mainFrame: { url: "https://bilipc.bilibili.com/index.html" },
    send(channel, ids) {
      if (channel === "BiliLoader.pluginsStopped") {
        for (const listener of listeners) listener(ids);
      }
    },
  }]);
  BiliLoader.plugins = Object.create(null);
  BiliLoader.pluginOrder = [];
  BiliLoader.pluginErrors = Object.create(null);
  BiliLoader.pendingErrors = Object.create(null);
  BiliLoader.path.plugins = fs.mkdtempSync(path.join(root, "plugins-"));
});

function fixture(dir, id, version, files = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { id, name: id, version, injects: { renderer: "renderer.js" }, ...files };
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, "renderer.js"), "// " + version);
}

test("配置按字段合并，默认值不写回，读取失败保留原文件", async t => {
  global.window = {};
  const source = fs.readFileSync(require.resolve("../packages/core/src/renderer/utils/config.js"));
  const { ConfigManager } = await import("data:text/javascript;base64," + source.toString("base64"));
  const id = "config-test";
  const dir = path.join(BiliLoader.path.plugins, id);
  fixture(dir, id, "1.0.0", { defaults: "defaults.json" });
  fs.writeFileSync(path.join(dir, "defaults.json"), '{"timeout":900000}');
  loadPluginsIfEnabled();
  const listeners = new Set();
  const api = BiliLoader.api;
  api.onConfigChanged = fn => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };
  t.mock.method(electron.webContents, "getAllWebContents", () => [{
    isDestroyed: () => false,
    mainFrame: { url: "https://bilipc.bilibili.com/index.html" },
    send(channel, key, saved) {
      if (channel === "BiliLoader.configChanged") {
        for (const listener of listeners) listener(key, saved);
      }
    },
  }]);
  const first = new ConfigManager(id);
  const second = new ConfigManager(id);
  try {
    await Promise.all([first.load(), second.load()]);
    assert.equal(first.get("timeout"), 900000);
    await Promise.all([first.set("a", true), second.set("b", true)]);
    assert.equal(second.get("a"), true);
    assert.equal(first.get("b"), true);
    const file = path.join(BiliLoader.path.data, id, "config.json");
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), { a: true, b: true });
    fs.writeFileSync(file, "{");
    const errors = t.mock.method(console, "error", () => {});
    assert.equal(await second.set("a", false), false);
    assert.equal(errors.mock.callCount(), 1);
    assert.equal(second.get("a"), true);
    assert.equal(fs.readFileSync(file, "utf8"), "{");
  } finally {
    first.dispose();
    second.dispose();
    delete api.onConfigChanged;
    delete global.window;
  }
  assert.equal(listeners.size, 0);
});

test("网页主帧和子帧只接收允许在网页执行的脚本配置", t => {
  const received = [];
  function frame(name, url) {
    return { url, send: (_channel, id) => received.push([name, id]) };
  }
  const client = frame("client", "https://bilipc.bilibili.com/index.html");
  const web = frame("web", "https://live.bilibili.com/");
  client.framesInSubtree = [client, frame("child", web.url), frame("other", "https://example.com/")];
  t.mock.method(electron.webContents, "getAllWebContents", () =>
    [client, web].map(mainFrame => ({ mainFrame, send: mainFrame.send, isDestroyed: () => false })));
  for (const id of ["renderer", "main", "web", "failed"]) {
    const dir = path.join(BiliLoader.path.plugins, id);
    fixture(dir, id, "1", {
      frames: id === "main" ? "main" : "all",
      injects: id === "renderer" ? { renderer: "renderer.js" } : { pageScripts: ["renderer.js"] },
    });
  }
  loadPluginsIfEnabled();
  BiliLoader.pluginErrors.failed = "激活失败";
  for (const id of ["", "renderer", "main", "failed", "web"]) BiliLoader.api.patchConfig(id, {});
  assert.deepEqual(received, [
    ["client", ""], ["client", "renderer"], ["client", "main"], ["client", "failed"],
    ["client", "web"], ["child", "web"], ["web", "web"],
  ]);
});

test("异步激活失败时逆序释放依赖链，保留无关插件和客户端网络监听", async t => {
  const handlers = new Map();
  const events = [];
  const app = new (require("node:events").EventEmitter)();
  t.mock.method(electron.ipcMain, "handle", (name, fn) => handlers.set(name, fn));
  electron.ipcMain.removeHandler = name => handlers.delete(name);
  electron.app.once = app.once.bind(app);
  t.after(() => {
    delete electron.app.once;
    delete electron.ipcMain.removeHandler;
    delete global.recordPluginEvent;
  });
  global.recordPluginEvent = value => events.push(value);
  const dependencies = { base: [], bridge: ["base"], child: ["bridge"], other: [] };
  for (const [id, deps] of Object.entries(dependencies)) {
    const dir = path.join(BiliLoader.path.plugins, id);
    fixture(dir, id, "1", { dependencies: deps, injects: id === "bridge" ? {} : { main: "main.js" } });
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
  const unsubscribe = BiliLoader.api.onPluginsStopped(ids => stopped.push(...ids));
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
  assert.deepEqual([...handlers.keys()], ["BiliLoader.plugin.other"]);
  assert.equal(webRequest.onBeforeRequest, original);
  assert.equal(listener, client);
  assert.deepEqual(events, ["dispose child", "dispose base", "ready other"]);
  app.emit("will-quit");
  assert.equal(handlers.size, 0);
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

test("重启前保留运行文件，替换失败后恢复并允许重试", t => {
  const id = "install-test";
  const dir = path.join(BiliLoader.path.plugins, id);
  const pending = path.join(BiliLoader.path.plugins, ".pending-" + id, "package");
  const entry = path.join(dir, "renderer.js");
  fixture(dir, id, "1.0.0");
  fixture(pending, id, "2.0.0");
  const rename = fs.renameSync;
  const lock = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === dir && !from.includes("-backup-")) throw new Error("file busy");
    return rename(from, to);
  });
  manager.applyPendingChanges();
  assert.match(BiliLoader.pendingErrors[id], /file busy/);
  const failed = manager.listPlugins().plugins.find(plugin => plugin.id === id);
  assert.equal(failed.version, "1.0.0");
  assert.equal(failed.path, dir);
  assert.match(failed.pendingError, /file busy/);
  assert.equal(fs.readFileSync(entry, "utf8"), "// 1.0.0");
  assert.ok(fs.existsSync(pending));
  lock.mock.restore();
  manager.applyPendingChanges();
  assert.equal(fs.readFileSync(entry, "utf8"), "// 2.0.0");
  assert.ok(!fs.existsSync(pending));
  loadPluginsIfEnabled();
  manager.uninstallPlugin(id);
  assert.ok(fs.existsSync(entry));
  const item = manager.listPlugins().plugins.find(plugin => plugin.id === id);
  assert.equal(item.uninstalled, true);
  assert.equal(item.pendingRestart, true);
});

test("卸载失败展示仍在运行的插件，清理数据失败保留重试提示", t => {
  const id = "remove-test";
  const dir = path.join(BiliLoader.path.plugins, id);
  const data = path.join(BiliLoader.path.data, id);
  fixture(dir, id, "1.0.0");
  loadPluginsIfEnabled();
  BiliLoader.api.patchConfig(id, { enabled: true });
  manager.uninstallPlugin(id, { removeData: true });
  const item = () => manager.listPlugins().plugins.find(plugin => plugin.id === id);
  const remove = fs.rmSync;
  let busy = dir;
  const lock = t.mock.method(fs, "rmSync", (target, options) => {
    if (target === busy) throw new Error("file busy");
    return remove(target, options);
  });
  manager.applyPendingChanges();
  assert.equal(item().uninstalled, false);
  assert.equal(item().loaded, true);
  assert.equal(item().pendingRestart, true);
  assert.match(item().pendingError, /file busy/);
  busy = data;
  BiliLoader.plugins = Object.create(null);
  manager.applyPendingChanges();
  assert.equal(item().loaded, false);
  assert.equal(item().uninstalled, true);
  assert.match(item().pendingError, /file busy/);
  lock.mock.restore();
  manager.applyPendingChanges();
  assert.equal(item(), undefined);
  assert.ok(!fs.existsSync(data));
});

async function createRendererLoader() {
  const source = fs.readFileSync(require.resolve("../packages/core/src/plugin_loader/renderer.js"));
  const { PluginRendererLoader } = await import("data:text/javascript;base64," + source.toString("base64"));
  return new PluginRendererLoader();
}

test("窗口运行时停止插件只清理其页面和生命周期，后续导航跳过已停止插件", async () => {
  const loader = await createRendererLoader();
  const events = [];
  BiliLoader.pluginOrder = ["late", "healthy"];
  for (const id of BiliLoader.pluginOrder) BiliLoader.plugins[id] = { manifest: {} };
  loader.activate = (id, plugin, controller) => {
    controller.signal.addEventListener("abort", () => events.push("dispose " + id));
    return {
      id, ctx: { pluginId: id },
      module: {
        onPageLoaded(url, ctx) {
          events.push(url + " " + id);
          ctx.onDispose(() => events.push("cleanup " + id));
        },
      },
    };
  };
  await loader.initialize();
  const first = new AbortController();
  await loader.navigate({ url: "A", signal: first.signal });
  electron.webContents.getAllWebContents()[0].send("BiliLoader.pluginsStopped", ["late"]);
  assert.deepEqual(events, ["A late", "A healthy", "cleanup late", "dispose late"]);
  first.abort();
  await loader.navigate({ url: "B", signal: new AbortController().signal });
  loader.dispose();
  assert.deepEqual(events.slice(4), ["cleanup healthy", "B healthy", "cleanup healthy", "dispose healthy"]);
});

test("快速导航只卸载一次，并取消已经过期的页面", async () => {
  const loader = await createRendererLoader();
  const events = [];
  BiliLoader.pluginOrder = ["demo"];
  BiliLoader.plugins.demo = { manifest: {} };
  loader.activate = id => ({
    id,
    ctx: { pluginId: id },
    module: {
      onPageLoaded(url, ctx) {
        events.push("load " + url);
        ctx.onDispose(() => events.push("cleanup " + url));
      },
      onPageUnloaded(url) {
        events.push("unload " + url);
      },
    },
  });
  await loader.initialize();
  let current;
  function navigate(url) {
    current?.abort();
    current = new AbortController();
    return loader.navigate({ url, signal: current.signal });
  }
  await navigate("A");
  await Promise.all([navigate("B"), navigate("C")]);
  assert.deepEqual(events, ["load A", "cleanup A", "unload A", "load C"]);
  current.abort();
  loader.dispose();
});
