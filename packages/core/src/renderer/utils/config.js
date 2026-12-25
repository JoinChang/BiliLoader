export class ConfigManager {
  constructor(pluginId = null, defaults = {}) {
    this.pluginId = pluginId;
    this.defaults = defaults;
    this.config = { ...defaults };
    this.loaded = false;
    this._listeners = new Set();
    this._revision = 0;
  }

  async load() {
    this._unsubscribe ??= BiliLoader.api.onConfigChanged((id, config) => {
      if (id === (this.pluginId || "")) this.applyRemoteConfig(config);
    });
    const revision = this._revision;
    try {
      const config = await BiliLoader.api.readConfig(this.pluginId);
      if (revision === this._revision) this.applyRemoteConfig(config);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  dispose() {
    this._unsubscribe?.();
    this._unsubscribe = null;
    this._listeners.clear();
    this.loaded = false;
    this._revision++;
  }

  get(key) {
    if (!this.loaded) throw new Error("配置尚未加载");
    return this.config[key];
  }

  set(key, value, options) {
    return this.patch({ [key]: value }, options);
  }

  async patch(changes, options = {}) {
    if (!this.loaded) throw new Error("配置尚未加载");
    const revision = this._revision;
    let saved;
    try {
      saved = await BiliLoader.api.patchConfig(this.pluginId, changes);
    } catch (error) {
      console.error("[BiliLoader] 保存配置失败", error);
      window.BiliComponents?.Toast.show({ content: "设置保存失败，请检查配置文件及写入权限" });
      return false;
    }
    // 广播可能比 invoke 的响应更早到达。
    if (revision === this._revision) this.applyRemoteConfig(saved);
    if (options.restart) {
      const { ConfirmDialog } = await import("../components/index.js");
      await new ConfirmDialog({
        title: "需要重启",
        content: "设置已更改，需要重启客户端才能生效。",
        confirmText: "立即重启",
        cancelText: "稍后",
        onConfirm: () => BiliLoader.api.relaunch(),
      }).show();
    }
    return true;
  }

  _syncToPageWorld() {
    if (!this.pluginId) return;
    window.__bililoader_pluginConfig__ = window.__bililoader_pluginConfig__ || {};
    window.__bililoader_pluginConfig__[this.pluginId] = { ...this.config };
  }

  applyRemoteConfig(remoteConfig) {
    const previous = this.config;
    const notify = this.loaded;
    this.config = { ...this.defaults, ...remoteConfig };
    this.loaded = true;
    this._revision++;
    this._syncToPageWorld();
    if (!notify) return;
    for (const key of new Set([...Object.keys(previous), ...Object.keys(this.config)])) {
      const value = this.config[key];
      if (JSON.stringify(previous[key]) === JSON.stringify(value)) continue;
      for (const listener of this._listeners) {
        try {
          listener(key, value);
        } catch (error) {
          console.error("[BiliLoader] 配置监听器执行失败", error);
        }
      }
    }
  }

  onChange(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }
}

Object.defineProperty(window, "BiliConfigManager", { value: ConfigManager, writable: false, configurable: false });
