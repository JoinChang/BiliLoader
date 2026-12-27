const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const {
  BiliLoader, PluginMainLoader, patchConfig, loadPluginsIfEnabled, mockMain, startPreloads,
} = require("./helpers.cjs");

const id = "bililoader-extension";

function loadExtension() {
  const dir = path.join(BiliLoader.path.plugins, id);
  fs.cpSync(path.resolve(__dirname, "../plugins", id), dir, { recursive: true });
  loadPluginsIfEnabled();
}

test("播放器从插件预加载入口加载广告过滤，响应开关并在插件停止时移除样式", async t => {
  loadExtension();
  patchConfig(id, { "filter-player-ad": true });
  const { jobs, styles, ipc } = await startPreloads(t);
  assert.equal(await jobs.get(id), null);
  const filtersAds = () => [...styles].some(css => css.includes(".ad-area") && /display:\s*none/.test(css));
  assert.ok(filtersAds());
  patchConfig(id, { "filter-player-ad": false });
  assert.equal(filtersAds(), false);
  patchConfig(id, { "filter-player-ad": true });
  assert.ok(filtersAds());
  ipc.emit("BiliLoader.pluginsStopped", {}, [id]);
  assert.equal(filtersAds(), false);
});

test("播放器按开关清理分享参数，页面退出后恢复默认复制", async t => {
  const { onPageLoaded } = await import("../plugins/bililoader-extension/src/renderer.js");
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

function startExtension(t) {
  const app = mockMain(t);
  loadExtension();
  const loader = new PluginMainLoader();
  loader.initialize();
  return { app, loader };
}

test("客户端默认休眠时间为 15 分钟，选择永不时禁用休眠", t => {
  const { loader } = startExtension(t);
  const client = { configService: { customConfig: {} } };
  loader.onBiliAppReady(client);
  assert.equal(client.configService.customConfig.fallAsleepTime, 900000);
  patchConfig(id, { "fall-asleep-time": 0 });
  loader.onBiliAppReady(client);
  assert.equal(client.configService.customConfig.fallAsleepTime, -1);
});

test("直播监听随开关、窗口和插件生命周期释放", t => {
  const { app, loader } = startExtension(t);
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
