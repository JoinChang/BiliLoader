const { Module } = require("module");
const path = require("path");
const { BrowserWindow: NativeBrowserWindow } = require("electron");
const { getLogs, clearLogs } = require("../logger.js");
const { protocolRegister } = require("../protocol_scheme/main.js");
const { PluginMainLoader } = require("../plugin_loader/main.js");
const { observeBiliApp } = require("./biliApp.js");

const loader = new PluginMainLoader();
loader.initialize();
observeBiliApp(app => loader.onBiliAppReady(app));

const debug = BiliLoader.api.readConfig().enableMcpServer === true;
const needsSubframes = BiliLoader.pluginOrder.some(id => {
  const plugin = BiliLoader.plugins[id];
  return plugin.path.injects.pageScripts.length && plugin.manifest.frames !== "main";
});

// Electron 22 按 constructor.name 筛选窗口，所有模块也需要共用同一个构造函数。
function observeNewBrowserWindow(callback) {
  class BrowserWindow extends NativeBrowserWindow {
    constructor(config) {
      const webPreferences = config?.webPreferences || {};
      const preferences = { ...webPreferences };
      if (debug) preferences.devTools = true;
      if (needsSubframes && !webPreferences.nodeIntegration) {
        preferences.nodeIntegrationInSubFrames = true;
      }
      super({ ...config, webPreferences: preferences });
      callback(this);
    }
  }

  const originalLoad = Module._load;
  Module._load = function (...args) {
    const loaded = originalLoad.apply(this, args);
    return args[0] === "electron" ? { ...loaded, BrowserWindow } : loaded;
  };
}

// 监听窗口创建
observeNewBrowserWindow(window => {
  if (debug) {
    window.webContents.on("before-input-event", (event, input) => {
      if (input.key === "F12" && input.type === "keyUp") window.webContents.toggleDevTools();
    });
  }

  protocolRegister(window.webContents.session.protocol);

  // 把日志发给渲染进程
  window.webContents.on("dom-ready", () => {
    for (const args of getLogs()) {
      window.webContents.send("BiliLoader.BiliLoader.log", ...args);
    }
    clearLogs();
  });

  // 新版 Electron 按会话注册，多个窗口共享会话时只注册一次。
  const { session } = window.webContents;
  const preload = path.join(BiliLoader.path.root, "src/hooks/preload.js");
  if (session.registerPreloadScript) {
    if (!session.getPreloadScripts().some(script => script.filePath === preload)) {
      session.registerPreloadScript({ type: "frame", filePath: preload });
    }
  } else {
    const getPreloadPaths = window.webContents._getPreloadPaths.bind(window.webContents);
    window.webContents._getPreloadPaths = () => [...getPreloadPaths(), preload];
  }

  // 通知插件加载器
  loader.onBrowserWindowCreated(window);
});
