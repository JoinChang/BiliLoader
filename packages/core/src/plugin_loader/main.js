const log = require("../init/clientLog.js");

exports.PluginMainLoader = class {
  constructor() {
    this.pluginExports = {};
  }

  initialize() {
    const plugins = BiliLoader.plugins || {};

    for (const pluginId in plugins) {
      const plugin = plugins[pluginId];
      const mainPath = plugin.path?.injects?.main;
      if (!mainPath) continue;

      try {
        const exports = require(mainPath);
        if (typeof exports === "object" && exports !== null) {
          this.pluginExports[pluginId] = exports;
        } else {
          log.warn(`[BiliLoader] 插件 ${pluginId} 主脚本未正确导出对象`);
        }
      } catch (e) {
        log.error(`[BiliLoader] 插件 ${pluginId} 主脚本加载失败：`, e);
        if (BiliLoader.pluginErrors) {
          BiliLoader.pluginErrors[pluginId] = e.message || String(e);
        }
      }
    }
  }

  _getContext(pluginId) {
    return {
      pluginId,
      readConfig: () => BiliLoader.api.readConfig(pluginId),
    };
  }

  _callPluginHook(hookName, target) {
    for (const pluginId in this.pluginExports) {
      const plugin = this.pluginExports[pluginId];
      if (typeof plugin[hookName] === "function") {
        try {
          plugin[hookName](target, this._getContext(pluginId));
        } catch (e) {
          log.error(`[BiliLoader] 插件 ${pluginId} 的 ${hookName} 执行出错：`, e);
        }
      }
    }
  }

  onBiliAppReady(app) {
    this._callPluginHook("onBiliAppReady", app);
  }

  onBrowserWindowCreated(window) {
    this._callPluginHook("onBrowserWindowCreated", window);
  }
}
