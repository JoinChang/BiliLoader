const { ipcRenderer } = require("electron");

const snapshot = ipcRenderer.sendSync("BiliLoader.bootstrap");
if (!snapshot) {
  module.exports = null;
  return;
}

// 激活失败可能早于渲染入口订阅。
const stopped = new Set();
const stopListeners = new Set();
const configListeners = new Map();

function notify(listeners, ...args) {
  for (const listener of listeners) {
    try { listener(...args); } catch (error) {
      console.error("[BiliLoader] 事件回调执行失败", error);
    }
  }
}

ipcRenderer.on("BiliLoader.pluginsStopped", (_event, ids) => {
  for (const id of ids) {
    stopped.add(id);
    configListeners.delete(id);
  }
  notify(stopListeners, ids);
});

function onPluginsStopped(listener) {
  if (stopped.size) listener([...stopped]);
  stopListeners.add(listener);
  return () => stopListeners.delete(listener);
}

ipcRenderer.on("BiliLoader.configChanged", (_event, id, config, changedKeys) => {
  const listeners = configListeners.get(id);
  if (listeners) notify(listeners, config, changedKeys);
});

function subscribe(id, listener) {
  if (!configListeners.has(id)) configListeners.set(id, new Set());
  const listeners = configListeners.get(id);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) configListeners.delete(id);
  };
}

function pluginBindings(id, signal) {
  function assertActive() {
    if (signal.aborted || stopped.has(id)) throw new Error("插件已停止：" + id);
  }
  return {
    ipc: {
      invoke(method, ...args) {
        assertActive();
        return ipcRenderer.invoke("BiliLoader.plugin." + id, method, ...args);
      },
    },
    config: {
      read() {
        assertActive();
        return ipcRenderer.invoke("BiliLoader.rendererConfig", id);
      },
      patch(changes) {
        assertActive();
        return ipcRenderer.invoke("BiliLoader.patchPluginConfig", id, changes);
      },
      onChange(listener) {
        assertActive();
        const off = subscribe(id, listener);
        signal.addEventListener("abort", off, { once: true });
        return () => {
          signal.removeEventListener("abort", off);
          off();
        };
      },
    },
  };
}

function createManagement(versions) {
  const callbacks = new Map();
  let sequence = 0;
  ipcRenderer.on("BiliLoader.progress", (_event, id, progress) => {
    try { callbacks.get(id)?.(progress); } catch (error) {
      console.error("[BiliLoader] 下载进度回调执行失败", error);
    }
  });
  async function invoke(method, args = [], onProgress) {
    const id = ++sequence;
    if (onProgress) callbacks.set(id, onProgress);
    try {
      return await ipcRenderer.invoke("BiliLoader.manage", method, args, id);
    } finally {
      callbacks.delete(id);
    }
  }
  return {
    versions,
    config: {
      read: () => invoke("readConfig"),
      patch: changes => invoke("patchConfig", [changes]),
      onChange: listener => subscribe("", listener),
    },
    openExternal: url => invoke("openExternal", [url]),
    openProfileFolder: () => invoke("openProfileFolder"),
    relaunch: () => invoke("relaunch"),
    checkBiliLoaderUpdate: options => invoke("checkBiliLoaderUpdate", [options]),
    updateBiliLoader: (url, progress) => invoke("updateBiliLoader", [url], progress),
    listPlugins: () => invoke("listPlugins"),
    setPluginEnabled: (id, enabled) => invoke("setPluginEnabled", [id, enabled]),
    installPluginFromRemote: (input, progress) => invoke("installPluginFromRemote", [input], progress),
    installPluginFromLocal: progress => invoke("installPluginFromLocal", [], progress),
    updatePlugin: (id, options, progress) => invoke("updatePlugin", [id, options], progress),
    uninstallPlugin: (id, options) => invoke("uninstallPlugin", [id, options]),
    checkPluginUpdate: () => invoke("checkPluginUpdate"),
    fetchPluginRegistry: url => invoke("fetchPluginRegistry", [url]),
    openPluginFolder: id => invoke("openPluginFolder", [id]),
  };
}

module.exports = {
  plugins: snapshot.plugins,
  pluginBindings,
  onPluginsStopped,
  management: snapshot.versions && createManagement(snapshot.versions),
};

ipcRenderer.on("BiliLoader.log", (_event, ...args) => {
  console.log(
    "%cBili%cLoader%c → %s",
    "color: #00BFFF; font-weight: bold",
    "color: #FF69B4; font-weight: bold",
    "color: #999999",
    args.join(" ")
  );
});
