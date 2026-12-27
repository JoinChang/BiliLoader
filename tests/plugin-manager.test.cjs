const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { execFileSync } = require("node:child_process");
const {
  root, BiliLoader, electron, manager, readPluginFiles, loadPluginsIfEnabled,
  clientFrame, fixture, patchConfig,
} = require("./helpers.cjs");

function createArchive(id, version, fields) {
  const cwd = fs.mkdtempSync(path.join(root, "zip-"));
  fixture(path.join(cwd, id), id, version, fields);
  const archive = path.join(cwd, "plugin.zip");
  if (process.platform === "win32") {
    execFileSync(path.join(process.env.SystemRoot, "System32", "tar.exe"), ["-acf", archive, id], { cwd, windowsHide: true });
  } else {
    execFileSync("zip", ["-rq", archive, id], { cwd });
  }
  return archive;
}

function pluginZip(id, version, fields) {
  return fs.readFileSync(createArchive(id, version, fields));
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
    const added = dialog.detail.split("\n").find(line => line.startsWith("新增运行范围："));
    assert.ok(added);
    assert.deepEqual(new Set(added.slice("新增运行范围：".length).split("、")),
      new Set(["main", "preload", "pageScripts", "哔哩哔哩网页帧"]));
    return { response: confirm ? 1 : 0 };
  } };
  t.after(() => { delete electron.dialog; });
  const canceled = await manager.updatePlugin(id, options);
  assert.equal(canceled.canceled, true);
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

test("导入运行中插件的新版本后，重启才替换文件，失败可回滚重试", async t => {
  const id = "install-test";
  const dir = path.join(BiliLoader.path.plugins, id);
  const entry = path.join(dir, "renderer.js");
  fixture(dir, id, "1.0.0");
  loadPluginsIfEnabled();
  const archive = createArchive(id, "2.0.0");
  electron.dialog = {
    showOpenDialog: async () => ({ filePaths: [archive] }),
    showMessageBox: async () => ({ response: 1 }),
  };
  t.after(() => { delete electron.dialog; });
  const { management } = clientFrame("index.html").runtime;
  await management.installPluginFromLocal();
  const item = () => manager.listPlugins().plugins.find(plugin => plugin.id === id);
  const queued = item();
  assert.equal(queued.pendingRestart, true);
  assert.equal(queued.loadedVersion, "1.0.0");
  assert.equal(queued.version, "2.0.0");
  assert.equal(fs.readFileSync(entry, "utf8"), "// 1.0.0");

  BiliLoader.plugins = Object.create(null);
  const rename = fs.renameSync;
  const lock = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === dir) {
      lock.mock.restore();
      throw new Error("file busy");
    }
    return rename(from, to);
  });
  manager.applyPendingChanges();
  const failed = item();
  assert.equal(failed.version, "1.0.0");
  assert.match(failed.pendingError, /file busy/);
  assert.equal(fs.readFileSync(entry, "utf8"), "// 1.0.0");

  manager.applyPendingChanges();
  assert.equal(fs.readFileSync(entry, "utf8"), "// 2.0.0");
  assert.equal(item().pendingError, null);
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
  assert.ok(fs.existsSync(path.join(dir, "renderer.js")));
  assert.equal(item().uninstalled, true);
  assert.equal(item().pendingRestart, true);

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
