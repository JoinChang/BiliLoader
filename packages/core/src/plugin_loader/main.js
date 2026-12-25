const BiliLoader = require("../init/runtime.js");
const { readConfig, patchConfig, onConfigChange } = require("../init/config.js");
const { app, ipcMain, webContents } = require("electron");
const log = require("../init/clientLog.js");
const { assertTrustedMainFrame, isTrustedAppUrl } = require("../init/security.js");
const webRequest = require("../hooks/webRequest.js");

function createContext(pluginId) {
  const cleanups = new Set();
  let disposed = false;
  function assertActive() {
    if (disposed) throw new Error("插件已停止：" + pluginId);
  }
  const channel = "BiliLoader.plugin." + pluginId;
  const methods = new Map();
  const ctx = {
    pluginId,
    manifest: BiliLoader.plugins[pluginId].manifest,
    config: {
      get(key) {
        assertActive();
        return readConfig(pluginId, true)[key];
      },
      set: (key, value) => ctx.config.patch({ [key]: value }),
      patch(changes) {
        assertActive();
        return patchConfig(pluginId, changes);
      },
      onChange(listener) {
        assertActive();
        const unsubscribe = onConfigChange(pluginId, listener);
        cleanups.add(unsubscribe);
        return () => {
          cleanups.delete(unsubscribe);
          unsubscribe();
        };
      },
    },
    webRequest: {
      addRule(rule) {
        assertActive();
        const remove = webRequest.addRule(pluginId, rule, ctx.config);
        cleanups.add(remove);
        return () => {
          cleanups.delete(remove);
          remove();
        };
      },
    },
    ipc: {
      handle(method, handler) {
        assertActive();
        if (typeof method !== "string" || !method || typeof handler !== "function") {
          throw new Error("无效的插件 IPC 方法");
        }
        if (methods.has(method)) throw new Error("重复注册插件方法：" + method);
        if (!methods.size) {
          ipcMain.handle(channel, (event, name, ...args) => {
            assertTrustedMainFrame(event, channel);
            const fn = methods.get(name);
            if (!fn) throw new Error("未知插件方法：" + name);
            return fn(...args);
          });
          cleanups.add(() => ipcMain.removeHandler(channel));
        }
        methods.set(method, handler);
      },
    },
    onDispose(cleanup) {
      if (disposed) cleanup();
      else cleanups.add(cleanup);
    },
  };
  return {
    ctx,
    dispose() {
      disposed = true;
      for (const cleanup of [...cleanups].reverse()) {
        try { cleanup(); } catch (error) {
          log.error(`[BiliLoader] 清理插件 ${pluginId} 失败`, error);
        }
      }
      cleanups.clear();
    },
  };
}

exports.PluginMainLoader = class {
  constructor() {
    this.pluginExports = Object.create(null);
    this.contexts = new Map();
  }

  initialize() {
    for (const id of BiliLoader.pluginOrder) {
      const plugin = BiliLoader.plugins[id];
      const failed = plugin.manifest.dependencies?.find(dep => BiliLoader.pluginErrors[dep]);
      if (failed) {
        BiliLoader.pluginErrors[id] = "依赖加载失败：" + failed;
        continue;
      }
      const main = plugin.path.injects.main;
      if (!main) continue;
      const context = createContext(id);
      try {
        const entry = require(main);
        if (!entry || typeof entry !== "object") throw new Error("主脚本必须导出对象");
        this.pluginExports[id] = entry;
        this.contexts.set(id, context);
        this._invoke(id, "onActivate");
      } catch (error) {
        context.dispose();
        this.contexts.delete(id);
        delete this.pluginExports[id];
        this._report(id, "initialize", error);
      }
    }
    app.once("will-quit", () => {
      for (const id of [...this.contexts.keys()].reverse()) this._deactivate(id);
    });
  }

  _deactivate(id) {
    try { this._invoke(id, "onDeactivate"); } catch (error) {
      this._report(id, "onDeactivate", error);
    }
    this.contexts.get(id).dispose();
    this.contexts.delete(id);
    delete this.pluginExports[id];
  }

  _activationRejected(id, error) {
    if (!this.contexts.has(id)) return;
    this._report(id, "onActivate", error);
    // 异步激活返回时，依赖它的插件可能已经启动，包括没有主进程入口的中间依赖。
    const failed = new Set([id]);
    for (const candidate of BiliLoader.pluginOrder) {
      const dependency = BiliLoader.plugins[candidate].manifest.dependencies?.find(dep => failed.has(dep));
      if (!dependency) continue;
      failed.add(candidate);
      BiliLoader.pluginErrors[candidate] ||= "依赖加载失败：" + dependency;
    }
    const stopped = [...failed].reverse();
    for (const candidate of stopped) {
      if (this.contexts.has(candidate)) this._deactivate(candidate);
    }
    if (!app.isReady()) return;
    for (const wc of webContents.getAllWebContents()) {
      try {
        if (!wc.isDestroyed() && isTrustedAppUrl(wc.mainFrame.url)) {
          wc.send("BiliLoader.pluginsStopped", stopped);
        }
      } catch (error) {
        log.warn("[BiliLoader] 通知窗口停止插件失败", error);
      }
    }
  }

  _report(id, hook, error) {
    BiliLoader.pluginErrors[id] = hook + "：" + (error?.message || String(error));
    log.error(`[BiliLoader] 插件 ${id} 的 ${hook} 执行失败`, error);
  }

  _invoke(id, hook, ...args) {
    const plugin = this.pluginExports[id];
    const result = plugin[hook]?.(...args, this.contexts.get(id).ctx);
    // 窗口构造和客户端启动均为同步入口，不能等待插件的后台工作。
    if (result?.then) {
      Promise.resolve(result).catch(error => {
        if (hook === "onActivate") this._activationRejected(id, error);
        else this._report(id, hook, error);
      });
    }
  }

  _callPluginHook(hook, target) {
    for (const id of this.contexts.keys()) {
      try { this._invoke(id, hook, target); } catch (error) {
        this._report(id, hook, error);
      }
    }
  }

  onBiliAppReady(app) {
    this._callPluginHook("onBiliAppReady", app);
  }

  onBrowserWindowCreated(window) {
    try {
      webRequest.observeSession(window.webContents.session);
    } catch (error) {
      log.error("[BiliLoader] 注册会话网络规则失败", error);
    }
    this._callPluginHook("onBrowserWindowCreated", window);
  }
};
