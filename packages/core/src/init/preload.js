const { ipcRenderer, contextBridge } = require("electron");

function invokeAPI(method, args) {
  return ipcRenderer.invoke("BiliLoader.BiliLoader.api", method, args);
}

const configChangedListeners = new Set();
ipcRenderer.on("BiliLoader.configChanged", (_event, pluginId, config) => {
  for (const listener of configChangedListeners) {
    try {
      listener(pluginId, config);
    } catch (e) {
      console.error("[BiliLoader] configChanged 回调执行失败:", e);
    }
  }
});

const updateProgressListeners = new Set();
ipcRenderer.on("BiliLoader.updateProgress", (_event, progress) => {
  for (const listener of updateProgressListeners) {
    try {
      listener(progress);
    } catch (e) {
      console.error("[BiliLoader] updateProgress 回调执行失败:", e);
    }
  }
});

// 在 Preload 中注入 BiliLoader 对象
const coreSnapshot = ipcRenderer.sendSync("BiliLoader.BiliLoader.BiliLoader");
if (!coreSnapshot || typeof coreSnapshot !== "object") {
  module.exports = false;
  return;
}

Object.defineProperty(globalThis, "BiliLoader", {
  value: {
    ...coreSnapshot,
    api: {
      readConfig: (...args) => invokeAPI("readConfig", args),
      writeConfig: (...args) => invokeAPI("writeConfig", args),
      openExternal: (...args) => invokeAPI("openExternal", args),
      openFolder: (...args) => invokeAPI("openFolder", args),
      openProfileFolder: () => invokeAPI("openProfileFolder", []),
      relaunch: () => invokeAPI("relaunch", []),
      checkBiliLoaderUpdate: (...args) => invokeAPI("checkBiliLoaderUpdate", args),
      updateBiliLoader: (...args) => invokeAPI("updateBiliLoader", args),
      listPlugins: () => invokeAPI("listPlugins", []),
      setPluginEnabled: (...args) => invokeAPI("setPluginEnabled", args),
      installPluginFromRemote: (...args) => invokeAPI("installPluginFromRemote", args),
      installPluginFromLocal: (...args) => invokeAPI("installPluginFromLocal", args),
      uninstallPlugin: (...args) => invokeAPI("uninstallPlugin", args),
      checkPluginUpdate: (...args) => invokeAPI("checkPluginUpdate", args),
      fetchPluginRegistry: (...args) => invokeAPI("fetchPluginRegistry", args),
      openPluginFolder: (...args) => invokeAPI("openPluginFolder", args),
      onConfigChanged: (listener) => {
        if (typeof listener !== "function") return () => {};
        configChangedListeners.add(listener);
        return () => configChangedListeners.delete(listener);
      },
      onUpdateProgress: (listener) => {
        if (typeof listener !== "function") return () => {};
        updateProgressListeners.add(listener);
        return () => updateProgressListeners.delete(listener);
      },
      setCache: (...args) => invokeAPI("setCache", args),
      getCache: (...args) => invokeAPI("getCache", args),
    },
  }
});

contextBridge.exposeInMainWorld("BiliLoader", BiliLoader);

// 劫持客户端方法: window.biliBridgePc.callNativeSync()
const originalSendSync = ipcRenderer.sendSync;
ipcRenderer.sendSync = function (channel, ...args) {
  // 不让客户端屏蔽 console.log 等方法
  if (channel === "config/getIsShowConsoleLog") {
    return true;
  }
  return originalSendSync.call(this, channel, ...args);
};

// 监听 ipcMain 日志事件
ipcRenderer.on("BiliLoader.BiliLoader.log", (event, ...args) => {
  console.log(
    "%cBili%cLoader%c → %s",
    "color: #00BFFF; font-weight: bold",
    "color: #FF69B4; font-weight: bold",
    "color: #999999",
    args.join(" ")
  );
});
