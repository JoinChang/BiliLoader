const { beforeEach, after } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { pathToFileURL } = require("node:url");
const vm = require("node:vm");
const { EventEmitter, once } = require("node:events");

Module.register("./renderer-loader.mjs", pathToFileURL(__filename));

const root = fs.mkdtempSync(path.join(os.tmpdir(), "bililoader-test-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.BILILOADER_PROFILE = root;

// 只替换 Electron 边界，配置、清单、安装和启动均使用真实文件。
const syncHandlers = new Map();
const handlers = new Map();
const windows = [];
const electron = {
  app: { getAppPath: () => path.resolve(__dirname, ".."), isReady: () => true },
  webContents: { getAllWebContents: () => windows },
  protocol: { registerSchemesAsPrivileged() {} },
  ipcMain: {
    on: (channel, fn) => syncHandlers.set(channel, fn),
    handle: (channel, fn) => handlers.set(channel, fn),
  },
};
const load = Module._load;
let PluginMainLoader, resolveFile, observeBiliApp;
try {
  Module._load = function (name, ...args) {
    if (name === "electron") return electron;
    if (name.endsWith("clientLog.js")) return { info() {}, error() {}, warn() {} };
    return load.call(this, name, ...args);
  };
  require("../packages/core/src/init/main.js");
  ({ resolveFile } = require("../packages/core/src/protocol_scheme/main.js"));
  ({ observeBiliApp } = require("../packages/core/src/hooks/biliApp.js"));
  ({ PluginMainLoader } = require("../packages/core/src/plugin_loader/main.js"));
} finally {
  Module._load = load;
}
const BiliLoader = require("../packages/core/src/init/runtime.js");
BiliLoader.path.builtinPlugins = path.join(root, "builtin");
const { readConfig, patchConfig } = require("../packages/core/src/init/config.js");
const manager = require("../packages/core/src/plugin_loader/manager.js");
const { readPluginFiles, resolveDependencies, loadPluginsIfEnabled } = require("../packages/core/src/plugin_loader/manifest.js");

beforeEach(() => {
  windows.length = 0;
  BiliLoader.plugins = Object.create(null);
  BiliLoader.pluginOrder = [];
  BiliLoader.pluginErrors = Object.create(null);
  BiliLoader.pendingErrors = Object.create(null);
  const profile = fs.mkdtempSync(path.join(root, "profile-"));
  BiliLoader.path.profile = profile;
  BiliLoader.path.plugins = path.join(profile, "plugins");
  BiliLoader.path.data = path.join(profile, "data");
  BiliLoader.path.config = path.join(profile, "config.json");
});

function fixture(dir, id, version, files = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { id, name: id, version, injects: { renderer: "renderer.js" }, ...files };
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, "renderer.js"), "// " + version);
}

function createIpc(page) {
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
  event.sender.send = frame.send;
  windows.push(event.sender);
  return { event, ipc };
}

function clientFrame(page) {
  const { event, ipc } = createIpc(page);
  const source = fs.readFileSync(require.resolve("../packages/core/src/init/preload.js"), "utf8");
  const module = {};
  new Function("require", "module", source)(() => ({ ipcRenderer: ipc }), module);
  return { ipc, event, runtime: module.exports };
}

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

async function startPreloads(t) {
  const { renderer } = await import("./renderer-loader.mjs");
  const { event, ipc } = createIpc("player.html");
  const location = new URL(event.senderFrame.url);
  const page = new EventTarget();
  const document = new EventTarget();
  const styles = new Set();
  const worlds = new Map();
  t.after(() => page.dispatchEvent(new Event("pagehide")));

  const webFrame = {
    insertCSS(css) {
      styles.add(css);
      return css;
    },
    removeInsertedCSS: key => styles.delete(key),
    executeJavaScriptInIsolatedWorld(id, [{ code, url }]) {
      if (!worlds.has(id)) {
        const window = {};
        window.top = window;
        worlds.set(id, vm.createContext({ AbortController, location, window, XMLHttpRequest: class {} }));
      }
      return vm.runInContext(code, worlds.get(id), {
        filename: url ? resolveFile(url) : location.href,
        importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
      });
    },
  };
  const hook = fs.readFileSync(require.resolve("../packages/core/src/hooks/preload.js"), "utf8");
  const context = vm.createContext({
    require: () => ({ ipcRenderer: ipc, webFrame }),
    process: { isMainFrame: true }, location, window: page, document, AbortController,
    fetch: async url => new Response(fs.readFileSync(resolveFile(url))),
    console,
  });
  const started = once(renderer, "start");
  vm.compileFunction(hook, [], { parsingContext: context })();
  document.dispatchEvent(new Event("DOMContentLoaded"));
  const [runtime] = await started;
  const jobs = new Map(runtime.plugins.map(plugin => [plugin.id, plugin.ready()]));
  return { runtime, jobs, styles, page, ipc, worlds };
}

module.exports = {
  root, BiliLoader, electron, handlers, PluginMainLoader, observeBiliApp,
  readConfig, patchConfig, manager, readPluginFiles, resolveDependencies, loadPluginsIfEnabled,
  fixture, clientFrame, mockMain, startPreloads,
};
