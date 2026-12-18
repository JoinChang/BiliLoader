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

// Electron 22 按 constructor.name 筛选窗口，所有模块也需要共用同一个构造函数。
function observeNewBrowserWindow(callback) {
  class BrowserWindow extends NativeBrowserWindow {
    constructor(config) {
      super({
        ...config,
        webPreferences: {
          ...config?.webPreferences,
          devTools: true,
          nodeIntegrationInSubFrames: true,
        }
      });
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
  // F12 打开 DevTools
  window.webContents.on("before-input-event", (event, input) => {
    if (input.key === "F12" && input.type === "keyUp") {
      window.webContents.toggleDevTools();
    }
  });

  // 注册 local:// 协议
  protocolRegister(window.webContents.session.protocol);

  // 把日志发给渲染进程
  window.webContents.on("dom-ready", () => {
    for (const args of getLogs()) {
      window.webContents.send("BiliLoader.BiliLoader.log", ...args);
    }
    clearLogs();
  });

  // 注入 Preload 脚本
  window.webContents._getPreloadPaths = new Proxy(window.webContents._getPreloadPaths, {
    apply(target, thisArg, argArray) {
      return [
        ...Reflect.apply(target, thisArg, argArray),
        path.join(BiliLoader.path.root, "src/hooks/preload.js")
      ];
    }
  });

  // 通知插件加载器
  loader.onBrowserWindowCreated(window);
});
