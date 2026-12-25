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
try {
  Module._load = function (name, ...args) {
    if (name === "electron") return electron;
    if (name.endsWith("clientLog.js")) return { info() {}, error() {}, warn() {} };
    return load.call(this, name, ...args);
  };
  require("../packages/core/src/init/main.js");
} finally {
  Module._load = load;
}
BiliLoader.path.builtinPlugins = path.join(root, "builtin");
const manager = require("../packages/core/src/plugin_loader/manager.js");
const { resolveDependencies, loadPluginsIfEnabled } = require("../packages/core/src/plugin_loader/manifest.js");

beforeEach(() => {
  BiliLoader.plugins = Object.create(null);
  BiliLoader.pluginOrder = [];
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

test("快速导航只卸载一次，并取消已经过期的页面", async () => {
  const source = fs.readFileSync(require.resolve("../packages/core/src/plugin_loader/renderer.js"));
  const { PluginRendererLoader } = await import("data:text/javascript;base64," + source.toString("base64"));
  const loader = new PluginRendererLoader();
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
