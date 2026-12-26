export class ConfigManager {
  constructor(store) {
    this.store = store;
    this.config = {};
    this.loaded = false;
    this._listeners = new Set();
    this._revision = 0;
  }

  async load() {
    this._unsubscribe ??= this.store.onChange(config => this.applyRemoteConfig(config));
    const revision = this._revision;
    try {
      const config = await this.store.read();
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

  set(key, value) {
    return this.patch({ [key]: value });
  }

  async patch(changes) {
    if (!this.loaded) throw new Error("配置尚未加载");
    const revision = this._revision;
    const saved = await this.store.patch(changes);
    // 广播可能比 invoke 的响应更早到达。
    if (revision === this._revision) this.applyRemoteConfig(saved);
  }

  applyRemoteConfig(remoteConfig) {
    const previous = this.config;
    const notify = this.loaded;
    this.config = remoteConfig;
    this.loaded = true;
    this._revision++;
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
