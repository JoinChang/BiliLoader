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

const { hiddenMethods, ...snapshot } = coreSnapshot;
// 插件在获取窗口快照之后、渲染入口订阅之前也可能异步激活失败。
const stoppedPlugins = new Set();
const stoppedListeners = new Set();
ipcRenderer.on("BiliLoader.pluginsStopped", (_event, ids) => {
  for (const id of ids) stoppedPlugins.add(id);
  for (const listener of stoppedListeners) {
    try { listener(ids); } catch (error) {
      console.error("[BiliLoader] 插件停止回调执行失败", error);
    }
  }
});

Object.defineProperty(globalThis, "BiliLoader", {
  value: {
    ...snapshot,
    api: {
      readConfig: (...args) => invokeAPI("readConfig", args),
      patchConfig: (id, changes) => invokeAPI("patchConfig", [id, changes]),
      writeConfig: (...args) => invokeAPI("writeConfig", args),
      openExternal: (...args) => invokeAPI("openExternal", args),
      openProfileFolder: () => invokeAPI("openProfileFolder", []),
      relaunch: () => invokeAPI("relaunch", []),
      checkBiliLoaderUpdate: (...args) => invokeAPI("checkBiliLoaderUpdate", args),
      updateBiliLoader: (...args) => invokeAPI("updateBiliLoader", args),
      listPlugins: () => invokeAPI("listPlugins", []),
      setPluginEnabled: (...args) => invokeAPI("setPluginEnabled", args),
      installPluginFromRemote: (...args) => invokeAPI("installPluginFromRemote", args),
      installPluginFromLocal: () => invokeAPI("installPluginFromLocal", []),
      uninstallPlugin: (...args) => invokeAPI("uninstallPlugin", args),
      checkPluginUpdate: (...args) => invokeAPI("checkPluginUpdate", args),
      fetchPluginRegistry: (...args) => invokeAPI("fetchPluginRegistry", args),
      openPluginFolder: (...args) => invokeAPI("openPluginFolder", args),
      onPluginsStopped(listener) {
        if (stoppedPlugins.size) listener([...stoppedPlugins]);
        stoppedListeners.add(listener);
        return () => stoppedListeners.delete(listener);
      },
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
      setCache: (key, value) => invokeAPI("setCache", [key, value]),
      getCache: (key) => invokeAPI("getCache", [key]),
    },
  }
});

for (const method of hiddenMethods) delete BiliLoader.api[method];
contextBridge.exposeInMainWorld("BiliLoader", BiliLoader);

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
