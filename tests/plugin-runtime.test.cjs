const { test, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { pathToFileURL } = require("node:url");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { execFileSync } = require("node:child_process");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "bililoader-test-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.BILILOADER_PROFILE = root;

// 客户端以 ES 模块加载渲染脚本，测试目录也按同样的方式解析相对导入。
const rendererRoot = path.join(root, "renderer-test");
for (const file of ["plugin_loader/renderer.js", "renderer/utils/assets.js", "renderer/utils/config.js"]) {
  const dest = path.join(rendererRoot, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(__dirname, "../packages/core/src", file), dest);
}
fs.writeFileSync(path.join(rendererRoot, "package.json"), '{"type":"module"}');

// 只替换 Electron 边界，配置、清单、安装和启动均使用真实文件。
const syncHandlers = new Map();
const handlers = new Map();
const electron = {
  app: { getAppPath: () => path.resolve(__dirname, ".."), isReady: () => true },
  webContents: { getAllWebContents: () => [] },
  ipcMain: {
    on: (channel, fn) => syncHandlers.set(channel, fn),
    handle: (channel, fn) => handlers.set(channel, fn),
  },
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
const BiliLoader = require("../packages/core/src/init/runtime.js");
BiliLoader.path.builtinPlugins = path.join(root, "builtin");
const { readConfig, patchConfig } = require("../packages/core/src/init/config.js");
const manager = require("../packages/core/src/plugin_loader/manager.js");
const { readPluginFiles, resolveDependencies, loadPluginsIfEnabled } = require("../packages/core/src/plugin_loader/manifest.js");

let onPluginsStopped;

beforeEach(t => {
  const listeners = new Set();
  onPluginsStopped = listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  t.after(() => {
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
  fs.rmSync(BiliLoader.path.config, { force: true });
});

function fixture(dir, id, version, files = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { id, name: id, version, injects: { renderer: "renderer.js" }, ...files };
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, "renderer.js"), "// " + version);
}

function pluginZip(id, version, fields) {
  const cwd = fs.mkdtempSync(path.join(root, "zip-"));
  fixture(path.join(cwd, id), id, version, fields);
  const archive = path.join(cwd, "plugin.zip");
  if (process.platform === "win32") {
    execFileSync(path.join(process.env.SystemRoot, "System32", "tar.exe"), ["-acf", archive, id], { cwd, windowsHide: true });
  } else {
    execFileSync("zip", ["-rq", archive, id], { cwd });
  }
  return fs.readFileSync(archive);
}

function mockDownloads(t, responses) {
  t.mock.method(require("node:dns").promises, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
  const requests = [];
  electron.net = {
    request({ url }) {
      requests.push(url);
      const req = new EventEmitter();
      req.setHeader = req.abort = () => {};
      req.end = () => {
        const body = responses.get(url);
        if (!body) return req.emit("error", new Error("未预期的请求：" + url));
        const buffer = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
        const res = new EventEmitter();
        res.statusCode = 200;
        res.headers = { "content-length": [String(buffer.length)] };
        req.emit("response", res);
        res.emit("data", buffer);
        res.emit("end");
      };
      return req;
    },
  };
  t.after(() => { delete electron.net; });
  return requests;
}

test("版本排序忽略构建信息，拒绝残缺和带非法后缀的版本", () => {
  for (const invalid of ["1.2.3oops", "1.x.3", "1.2", "01.2.3", "1.2.3-beta.01", "1.2.3+"]) {
    assert.throws(() => manager.compareVersions("1.2.3", invalid), /版本号/);
  }
  assert.equal(manager.compareVersions("1.2.3+one", "v1.2.3+two"), 0);
  assert.ok(manager.compareVersions("1.2.3-beta.9", "1.2.3-beta.10") > 0);
  assert.ok(manager.compareVersions("1.2.3-beta.10", "1.2.3") > 0);
});

test("内置插件通过运行时清单校验，未知字段和错误类型定位到对应字段", () => {
  const plugins = path.resolve(__dirname, "../plugins");
  for (const entry of fs.readdirSync(plugins, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(plugins, entry.name);
    readPluginFiles(dir, JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")));
  }
  const manifest = { id: "demo", name: "示例", version: "1.0.0-beta.2+build.1" };
  readPluginFiles(root, manifest);
  for (const [invalid, field] of [
    [{ extra: true }, /extra/],
    [{ injects: { render: "typo.js" } }, /injects\.render/],
    [{ dependencies: ["con.txt"] }, /dependencies\.0/],
    [{ author: {} }, /author/],
    [{ version: "1.0.0-beta.01" }, /version/],
    [{ defaults: "../defaults.json" }, /defaults/],
  ]) {
    assert.throws(() => readPluginFiles(root, { ...manifest, ...invalid }), field);
  }
  assert.throws(() => readPluginFiles(root, { ...manifest, defaults: "missing.json" }), /文件不存在/);
});

test("重启只应用比本地更新且包内版本与标签一致的暂存包", t => {
  const { applyPendingUpdate, writePendingManifest } = require("../packages/core/src/init/updater.js");
  const home = path.join(root, "installed");
  const pending = path.join(root, "pending-update");
  function stage(dir, version) {
    const core = path.join(dir, "packages/core");
    fs.mkdirSync(path.join(core, "src"), { recursive: true });
    for (const parent of [dir, core]) {
      fs.writeFileSync(path.join(parent, "package.json"), JSON.stringify({ version }));
    }
    fs.writeFileSync(path.join(core, "src/entry.js"), "// " + version);
  }
  stage(home, "1.2.0");
  const error = t.mock.method(console, "error", () => {});
  for (const [version, tag] of [["1.1.0", "v1.1.0"], ["1.2.0", "v1.2.0"], ["1.3.0", "v1.4.0"], ["1.3.0", "v1.3.0"]]) {
    stage(pending, version);
    writePendingManifest(pending, { tagName: tag });
    const applied = applyPendingUpdate(root, home);
    assert.equal(applied, tag === "v1.3.0");
    assert.equal(fs.existsSync(pending), false);
    assert.equal(fs.readFileSync(path.join(home, "packages/core/src/entry.js"), "utf8"),
      applied ? "// 1.3.0" : "// 1.2.0");
  }
  assert.equal(error.mock.callCount(), 1);
  assert.match(error.mock.calls[0].arguments[1], /版本.*不一致/);
});

test("更新按本地来源重新解析，版本变化或新增入口被取消时保留原包，允许重试", async t => {
  const id = "remote";
  const dir = path.join(BiliLoader.path.plugins, id);
  fixture(dir, id, "1.0.0");
  const source = { type: "github", owner: "author", repo: "project" };
  const meta = path.join(dir, ".bililoader-source.json");
  fs.writeFileSync(meta, JSON.stringify(source));
  const api = "https://api.github.com/repos/author/project/releases/latest";
  const zip = "https://example.com/release.zip";
  const release = { tag_name: "v2.0.0+one", assets: [{ name: "plugin.zip", browser_download_url: zip }] };
  const responses = new Map([[api, release]]);
  const requests = mockDownloads(t, responses);
  const info = await manager.checkPluginUpdate(id);
  assert.equal(info.hasUpdate, true);
  const options = { currentVersion: info.currentVersion, expectedVersion: info.latestVersion };
  release.tag_name = "v2.0.1";
  await assert.rejects(manager.updatePlugin(id, options), /更新目标已变更/);
  assert.deepEqual(requests, [api, api]);
  release.tag_name = info.latestVersion;
  responses.set(zip, pluginZip(id, "2.0.0+two"));
  await assert.rejects(manager.updatePlugin(id, options), /版本与检查结果不一致/);
  responses.set(zip, pluginZip(id, "2.0.0+one", {
    injects: { main: "renderer.js", preload: "renderer.js", pageScripts: ["renderer.js"] },
  }));
  let confirm;
  electron.dialog = { showMessageBox: async (_window, dialog) => {
    assert.match(dialog.detail, /新增运行范围：main、preload、pageScripts、哔哩哔哩网页帧/);
    return { response: confirm ? 1 : 0 };
  } };
  t.after(() => { delete electron.dialog; });
  const canceled = await manager.updatePlugin(id, options);
  assert.equal(canceled.canceled, true);
  assert.equal(requests.at(-1), zip);
  assert.equal(manager.listPlugins().plugins[0].version, "1.0.0");
  confirm = true;
  const progress = [];
  const running = manager.updatePlugin(id, options, value => progress.push(value));
  assert.throws(() => manager.uninstallPlugin(id), /正在安装或更新/);
  await assert.rejects(manager.updatePlugin(id, options), /正在安装或更新/);
  assert.equal((await running).version, "2.0.0+one");
  assert.deepEqual([...new Set(progress.map(value => value.phase))],
    ["resolving", "downloading", "extracting", "verifying", "confirming", "installing"]);
  assert.ok(progress.some(value => value.percent === 100 && value.receivedBytes === responses.get(zip).length));
  assert.equal(JSON.parse(fs.readFileSync(meta)).pinnedRef, null);
  assert.equal(manager.uninstallPlugin(id).pendingRestart, false);
});

test("插件源逐项报告错误，下载前重新核对来源地址，保持固定引用", async t => {
  const registryUrl = "https://example.com/index.json";
  const item = { id: "example", version: "1.0.0", downloadUrl: "https://example.com/plugin.zip" };
  const entries = [item, { ...item, id: "invalid", version: "1.x.0" }, { ...item, id: "copy" }, { ...item, id: "copy" }];
  const requests = mockDownloads(t, new Map([[registryUrl, entries]]));
  const registry = await manager.fetchPluginRegistry(registryUrl);
  const [valid, invalid, duplicate, second] = registry.plugins;
  assert.match(invalid.error, /版本号/);
  assert.match(duplicate.error, /重复/);
  assert.equal(duplicate.error, second.error);
  item.downloadUrl = "https://example.com/changed.zip";
  await assert.rejects(manager.installPluginFromRemote(valid), /插件源或本地版本已变更/);
  const dir = path.join(BiliLoader.path.plugins, item.id);
  fixture(dir, item.id, "1.0.0");
  fs.writeFileSync(path.join(dir, ".bililoader-source.json"), JSON.stringify({
    type: "github", owner: "author", repo: "pinned", pinnedRef: "dev",
  }));
  await assert.rejects(manager.updatePlugin(item.id, { currentVersion: "1.0.0", expectedVersion: "1.1.0" }), /更新目标已变更/);
  assert.deepEqual(requests, [registryUrl, registryUrl]);
});

function clientFrame(page) {
  const frame = { url: "https://bilipc.bilibili.com/" + page };
  const event = { senderFrame: frame, sender: { mainFrame: frame, isDestroyed: () => false } };
  const ipc = new EventEmitter();
  frame.send = (channel, ...args) => ipc.emit(channel, {}, ...args);
  ipc.sendSync = (channel, ...args) => {
    const request = { ...event };
    syncHandlers.get(channel)(request, ...args);
    return request.returnValue;
  };
  ipc.invoke = async (channel, ...args) => handlers.get(channel)(event, ...args);
  const source = fs.readFileSync(require.resolve("../packages/core/src/init/preload.js"), "utf8");
  const module = {};
  new Function("require", "module", source)(() => ({ ipcRenderer: ipc }), module);
  return { ipc, event, runtime: module.exports };
}

test("主界面从链接和插件源并行安装时，下载进度按请求返回", async t => {
  const registryUrl = "https://example.com/registry.json";
  const direct = "https://example.com/direct.zip";
  const item = { id: "catalog", version: "1.0.0", downloadUrl: "https://example.com/catalog.zip" };
  const zip = pluginZip(item.id, item.version);
  const other = pluginZip("direct", "1.0.0", { description: "direct" });
  mockDownloads(t, new Map([[registryUrl, [item]], [item.downloadUrl, zip], [direct, other]]));
  electron.dialog = { showMessageBox: async () => ({ response: 1 }) };
  t.after(() => { delete electron.dialog; });
  const { management } = clientFrame("index.html").runtime;
  const registry = await management.fetchPluginRegistry(registryUrl);
  const progress = [[], []];
  const results = await Promise.all([registry.plugins[0], direct].map((input, i) =>
    management.installPluginFromRemote(input, value => progress[i].push(value))));
  assert.deepEqual(results.map(result => result.id), ["catalog", "direct"]);
  for (const [i, file] of [zip, other].entries()) {
    const downloads = progress[i].filter(value => value.receivedBytes > 0);
    assert.ok(downloads.some(value => value.receivedBytes === file.length));
    assert.ok(downloads.every(value => value.totalBytes === file.length));
  }
});

test("管理操作仅限主界面，播放窗口和子帧不能读写框架配置", async () => {
  const index = clientFrame("index.html");
  const player = clientFrame("player.html");
  assert.equal((await index.runtime.management.config.read()).enabled, true);
  assert.equal(player.runtime.management, null);
  assert.equal(globalThis.BiliLoader, undefined);
  assert.equal(handlers.has("BiliLoader.BiliLoader.api"), false);
  for (const method of ["readConfig", "patchConfig", "listPlugins", "relaunch"]) {
    await assert.rejects(player.ipc.invoke("BiliLoader.manage", method, []), /无效的管理请求/);
  }
  await assert.rejects(index.ipc.invoke("BiliLoader.manage", "writeConfig", []), /未知的管理方法/);
  index.event.senderFrame = { ...index.event.senderFrame };
  assert.equal(index.ipc.sendSync("BiliLoader.bootstrap"), null);
  await assert.rejects(index.runtime.management.listPlugins(), /非受信任/);
});

test("全局配置缺失按默认值启动，损坏时暂停插件和调试并保留原文件", async () => {
  const file = BiliLoader.path.config;
  const { management } = clientFrame("index.html").runtime;
  assert.equal(readConfig().enabled, true);
  await assert.rejects(management.config.patch({ enableMcpServer: "false" }), /布尔值/);
  await assert.rejects(management.config.patch({ mcpDebugPort: 65535 }), /mcpDebugPort/);
  assert.equal(fs.existsSync(file), false);
  fixture(path.join(BiliLoader.path.plugins, "demo"), "demo", "1.0.0");
  for (const raw of ["{", '{"enableMcpServer":"false"}', '{"disabledPlugins":false}']) {
    fs.writeFileSync(file, raw);
    const startup = readConfig();
    loadPluginsIfEnabled(startup);
    assert.deepEqual(BiliLoader.pluginOrder, []);
    assert.equal(startup.enableMcpServer, false);
    await assert.rejects(management.config.read());
    await assert.rejects(management.config.patch({ enabled: true }));
    assert.equal(fs.readFileSync(file, "utf8"), raw);
  }
  fs.writeFileSync(file, '{"enableMcpServer":true,"disabledPlugins":["demo"]}');
  assert.equal(readConfig().enableMcpServer, true);
  loadPluginsIfEnabled();
  assert.deepEqual(BiliLoader.pluginOrder, []);
});

test("插件配置与 IPC 绑定到自身，停止后拒绝旧引用并解除订阅", async t => {
  for (const id of ["first", "second"]) {
    fixture(path.join(BiliLoader.path.plugins, id), id, "1.0.0");
  }
  loadPluginsIfEnabled();
  const { runtime, ipc } = clientFrame("player.html");
  const first = runtime.pluginBindings("first", new AbortController().signal);
  const second = runtime.pluginBindings("second", new AbortController().signal);
  handlers.set("BiliLoader.plugin.first", (_event, method) => method);
  t.after(() => handlers.delete("BiliLoader.plugin.first"));
  assert.equal(await first.ipc.invoke("example"), "example");
  const seen = [];
  first.config.onChange(value => seen.push(value));
  await first.config.patch({ enabled: true });
  assert.deepEqual(await first.config.read(), { enabled: true });
  assert.deepEqual(await second.config.read(), {});
  for (const id of ["", null, "missing"]) {
    await assert.rejects(ipc.invoke("BiliLoader.patchPluginConfig", id, {}), /未激活/);
    await assert.rejects(ipc.invoke("BiliLoader.rendererConfig", id), /未激活/);
  }
  assert.match(ipc.sendSync("BiliLoader.preloadConfig", "first").error, /缺少入口/);
  ipc.emit("BiliLoader.configChanged", {}, "second", { enabled: false });
  ipc.emit("BiliLoader.configChanged", {}, "first", { enabled: true });
  BiliLoader.pluginErrors.first = "failed";
  ipc.emit("BiliLoader.pluginsStopped", {}, ["first"]);
  ipc.emit("BiliLoader.configChanged", {}, "first", { enabled: false });
  assert.deepEqual(seen, [{ enabled: true }]);
  assert.throws(() => first.ipc.invoke("example"), /已停止/);
  assert.throws(() => first.config.patch({}), /已停止/);
  await assert.rejects(ipc.invoke("BiliLoader.rendererConfig", "first"), /未激活/);
  assert.deepEqual(await second.config.read(), {});
});

function startPreloads(code, injectScripts) {
  const { runtime, ipc } = clientFrame("player.html");
  const styles = new Set();
  const webFrame = {
    insertCSS(css) {
      styles.add(css);
      return css;
    },
    removeInsertedCSS: key => styles.delete(key),
  };
  const page = new EventTarget();
  const fetch = async () => ({ ok: true, text: async () => code });
  const source = fs.readFileSync(require.resolve("../packages/core/src/plugin_loader/preload.js"), "utf8");
  const module = {};
  new Function("require", "module", "window", "fetch", source)(
    () => ({ ipcRenderer: ipc, webFrame }), module, page, fetch);
  const worlds = new Map();
  const urls = new Map();
  const result = module.exports(runtime, injectScripts, (id, source, url) => {
    urls.set(id, url);
    if (!worlds.has(id)) worlds.set(id, vm.createContext({ AbortController }));
    return vm.runInContext(source, worlds.get(id));
  }, new Map());
  const jobs = new Map(result.plugins.map(plugin => [plugin.id, plugin.ready()]));
  return { jobs, styles, page, ipc, worlds, urls };
}

test("Preload 各自使用独立的全局对象，停止时移除本插件样式", async () => {
  for (const id of ["left", "right"]) {
    fixture(path.join(BiliLoader.path.plugins, id), id, "1.0.0", { injects: { preload: "renderer.js" } });
  }
  loadPluginsIfEnabled();
  const { jobs, styles, ipc, page, urls } = startPreloads(`
      if (globalThis.started || typeof require !== "undefined") throw new Error("共享了执行环境");
      globalThis.started = true;
      ctx.insertCSS(ctx.pluginId);
      await ctx.config.set("owner", ctx.pluginId);
  `);
  for (const [id, job] of jobs) {
    assert.equal(await job, null);
    assert.equal(readConfig(id).owner, id);
  }
  const preloadUrls = [...urls.values()].sort();
  assert.equal(preloadUrls.length, 2);
  assert.ok(preloadUrls[0].endsWith("/left/renderer.js"));
  assert.ok(preloadUrls[1].endsWith("/right/renderer.js"));
  assert.deepEqual(styles, new Set(["left", "right"]));
  ipc.emit("BiliLoader.pluginsStopped", {}, ["left"]);
  assert.deepEqual(styles, new Set(["right"]));
  page.dispatchEvent(new Event("pagehide"));
  assert.equal(styles.size, 0);
});

test("挂起的 Preload 只阻塞依赖方，停止时立即释放", async () => {
  for (const id of ["a-slow", "child", "other"]) {
    fixture(path.join(BiliLoader.path.plugins, id), id, "1.0.0", {
      injects: { preload: "renderer.js" },
      dependencies: id === "child" ? ["a-slow"] : [],
    });
  }
  loadPluginsIfEnabled();
  const { jobs, styles, ipc, page } = startPreloads(`
    ctx.insertCSS(ctx.pluginId);
    if (ctx.pluginId === "a-slow") await new Promise(() => {});
  `);
  assert.equal(await jobs.get("other"), null);
  assert.deepEqual(styles, new Set(["a-slow", "other"]));
  ipc.emit("BiliLoader.pluginsStopped", {}, ["child", "a-slow"]);
  assert.match(await jobs.get("a-slow"), /已停止/);
  assert.match(await jobs.get("child"), /已停止/);
  assert.deepEqual(styles, new Set(["other"]));
  page.dispatchEvent(new Event("pagehide"));
});

test("页面脚本失败后清理样式并阻止依赖插件的预加载和页面脚本", async t => {
  const scripts = [];
  for (const id of ["base", "dependent", "separate"]) {
    fixture(path.join(BiliLoader.path.plugins, id), id, "1.0.0", {
      injects: { preload: "renderer.js", pageScripts: ["renderer.js"] },
      dependencies: id === "dependent" ? ["base"] : [],
    });
  }
  loadPluginsIfEnabled();
  const errors = t.mock.method(console, "error", () => {});
  const { jobs, styles, page } = startPreloads("ctx.insertCSS(ctx.pluginId)", ({ id }) => {
    scripts.push(id);
    if (id === "base") throw new Error("script failed");
  });
  assert.match(await jobs.get("base"), /script failed/);
  assert.match(await jobs.get("dependent"), /依赖.*base/);
  assert.equal(await jobs.get("separate"), null);
  assert.equal(errors.mock.callCount(), 1);
  assert.deepEqual(scripts.sort(), ["base", "separate"]);
  assert.deepEqual(styles, new Set(["separate"]));
  page.dispatchEvent(new Event("pagehide"));
});

test("配置按字段合并，默认值不写回，读取失败保留原文件", async t => {
  const { ConfigManager } = await import(pathToFileURL(path.join(rendererRoot, "renderer/utils/config.js")));
  const id = "config-test";
  const dir = path.join(BiliLoader.path.plugins, id);
  fixture(dir, id, "1.0.0", { defaults: "defaults.json" });
  fs.writeFileSync(path.join(dir, "defaults.json"), '{"timeout":900000}');
  loadPluginsIfEnabled();
  const listeners = new Set();
  const store = {
    read: () => readConfig(id, true),
    patch: changes => patchConfig(id, changes),
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  t.mock.method(electron.webContents, "getAllWebContents", () => [{
    isDestroyed: () => false,
    mainFrame: { url: "https://bilipc.bilibili.com/index.html" },
    send(channel, key, saved) {
      if (channel === "BiliLoader.configChanged") {
        if (key === id) for (const listener of listeners) listener(saved);
      }
    },
  }]);
  const first = new ConfigManager(store);
  const second = new ConfigManager(store);
  try {
    await Promise.all([first.load(), second.load()]);
    assert.equal(first.get("timeout"), 900000);
    const changes = [];
    second.onChange((key, value) => changes.push([key, value]));
    await Promise.all([first.set("a", true), second.set("b", true)]);
    await first.set("a", true);
    assert.deepEqual(changes, [["a", true], ["b", true]]);
    assert.equal(second.get("a"), true);
    assert.equal(first.get("b"), true);
    const file = path.join(BiliLoader.path.data, id, "config.json");
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), { a: true, b: true });
    fs.writeFileSync(file, "{");
    await assert.rejects(second.set("a", false), SyntaxError);
    assert.equal(second.get("a"), true);
    assert.equal(fs.readFileSync(file, "utf8"), "{");
  } finally {
    first.dispose();
    second.dispose();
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
    fixture(dir, id, "1.0.0", {
      frames: id === "main" ? "main" : "all",
      injects: id === "renderer" ? { renderer: "renderer.js" } : { pageScripts: ["renderer.js"] },
    });
  }
  loadPluginsIfEnabled();
  BiliLoader.pluginErrors.failed = "激活失败";
  for (const id of ["", "renderer", "main", "failed", "web"]) patchConfig(id, { changed: true });
  assert.deepEqual(received, [
    ["client", ""], ["client", "renderer"], ["client", "main"],
    ["client", "web"], ["child", "web"], ["web", "web"],
  ]);
});

function mockMain(t) {
  const app = new EventEmitter();
  electron.ipcMain.removeHandler = name => handlers.delete(name);
  electron.app.once = app.once.bind(app);
  t.after(() => {
    app.emit("will-quit");
    delete electron.app.once;
    delete electron.ipcMain.removeHandler;
    delete global.recordPluginEvent;
  });
  return app;
}

test("Main 和 Preload 只通知变更字段，写入失败均拒绝且保留原文件", async t => {
  mockMain(t);
  const id = "config-bridge";
  const dir = path.join(BiliLoader.path.plugins, id);
  fixture(dir, id, "1.0.0", { injects: { main: "main.js", preload: "renderer.js" } });
  fs.writeFileSync(path.join(dir, "main.js"), `
    exports.onActivate = ctx => {
      ctx.config.onChange((key, value) => recordPluginEvent("main", key, value));
      ctx.ipc.handle("changed", (key, value) => recordPluginEvent("preload", key, value));
    };
  `);
  const events = [];
  global.recordPluginEvent = (...args) => events.push(args);
  loadPluginsIfEnabled();
  const loader = new PluginMainLoader();
  loader.initialize();
  const { jobs, ipc, page, worlds } = startPreloads(`
    ctx.config.onChange((key, value) => ctx.ipc.invoke("changed", key, value));
    globalThis.save = () => ctx.config.set("a", 2);
  `);
  t.after(() => page.dispatchEvent(new Event("pagehide")));
  assert.equal(await jobs.get(id), null);
  t.mock.method(electron.webContents, "getAllWebContents", () => [{
    isDestroyed: () => false,
    mainFrame: { url: "https://bilipc.bilibili.com/player.html" },
    send: (channel, ...args) => ipc.emit(channel, {}, ...args),
  }]);
  const { config } = loader.contexts.get(id).ctx;
  assert.equal(await config.patch({ a: 1, b: "ok" }), undefined);
  await config.patch({ a: 1, b: "ok" });
  for (const scope of ["preload", "main"]) {
    assert.deepEqual(events.filter(([source]) => source === scope), [[scope, "a", 1], [scope, "b", "ok"]]);
  }
  const file = path.join(BiliLoader.path.data, id, "config.json");
  fs.writeFileSync(file, "{");
  await assert.rejects(config.set("a", 2), SyntaxError);
  const [preload] = worlds.values();
  await assert.rejects(preload.save(), SyntaxError);
  assert.equal(fs.readFileSync(file, "utf8"), "{");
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
  const unsubscribe = onPluginsStopped(ids => stopped.push(...ids));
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
  patchConfig(id, { enabled: true });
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

test("附属插件在播放器内清理分享参数，页面退出后恢复默认复制", async t => {
  const dir = path.join(rendererRoot, "extension");
  fs.cpSync(path.resolve(__dirname, "../plugins/bililoader-extension/src"), dir, { recursive: true });
  const { onPageLoaded } = await import(pathToFileURL(path.join(dir, "renderer.js")));
  const page = new AbortController();
  let selected = "https://www.bilibili.com/video/BV17x411w7KC?p=2&vd_source=test#reply";
  const settings = { "clean-share-url": true };
  global.document = new EventTarget();
  global.window = { getSelection: () => selected };
  t.after(() => {
    page.abort();
    delete global.document;
    delete global.window;
  });
  onPageLoaded("https://bilipc.bilibili.com/player.html", {
    config: { get: key => settings[key] },
    signal: page.signal,
  });
  function copy() {
    const event = new Event("copy", { cancelable: true });
    const data = new Map();
    event.clipboardData = { setData: (key, value) => data.set(key, value) };
    return document.dispatchEvent(event) ? selected : data.get("text/plain");
  }
  assert.equal(copy(), "https://www.bilibili.com/video/BV17x411w7KC?p=2#reply");
  settings["clean-share-url"] = false;
  assert.equal(copy(), selected);
  settings["clean-share-url"] = true;
  selected = "https://www.bilibili.com/video/BV17x411w7KC?title=a%20b";
  assert.equal(copy(), selected);
  page.abort();
  selected += "&from=share";
  assert.equal(copy(), selected);
});

test("附属插件沿用休眠设置并随配置、窗口和插件释放直播监听", t => {
  const app = mockMain(t);
  const id = "bililoader-extension";
  const dir = path.join(BiliLoader.path.plugins, id);
  fs.cpSync(path.resolve(__dirname, "../plugins", id), dir, { recursive: true });
  loadPluginsIfEnabled();
  const loader = new PluginMainLoader();
  loader.initialize();
  const client = { configService: { customConfig: {} } };
  loader.onBiliAppReady(client);
  assert.equal(client.configService.customConfig.fallAsleepTime, 900000);
  patchConfig(id, { "fall-asleep-time": 0 });
  loader.onBiliAppReady(client);
  assert.equal(client.configService.customConfig.fallAsleepTime, -1);

  function openWindow() {
    const win = new EventEmitter();
    win.webContents = new EventEmitter();
    win.webContents.session = { webRequest: { onBeforeRequest() {} } };
    loader.onBrowserWindowCreated(win);
    return win;
  }
  const first = openWindow();
  patchConfig(id, { "stealth-live": true });
  const second = openWindow();
  assert.equal(first.webContents.listenerCount("did-start-loading"), 1);
  first.emit("closed");
  assert.equal(first.webContents.listenerCount("did-start-loading"), 0);
  patchConfig(id, { "stealth-live": false });
  assert.equal(second.webContents.listenerCount("did-start-loading"), 0);
  patchConfig(id, { "stealth-live": true });
  assert.equal(second.webContents.listenerCount("did-start-loading"), 1);
  app.emit("will-quit");
  assert.equal(second.webContents.listenerCount("did-start-loading"), 0);
});

async function createRendererLoader() {
  const { PluginRendererLoader } = await import(pathToFileURL(path.join(rendererRoot, "plugin_loader/renderer.js")));
  return new PluginRendererLoader();
}

test("窗口运行时停止插件只清理其页面和生命周期，后续导航跳过已停止插件", async () => {
  const loader = await createRendererLoader();
  const events = [];
  const plugins = ["late", "healthy"].map(id => ({ id, manifest: {} }));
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
  await loader.initialize(plugins, onPluginsStopped);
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
  const plugins = [{ id: "demo", manifest: {} }];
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
  await loader.initialize(plugins, onPluginsStopped);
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
