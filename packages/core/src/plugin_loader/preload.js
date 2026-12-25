const { ipcRenderer, webFrame } = require("electron");

// 0 是客户端页面，999 是 Electron 的 preload。插件各自在独立上下文执行。
const FIRST_PLUGIN_WORLD = 1000;

function preloadContext(plugin, bindings, signal) {
  const { id, manifest } = plugin;
  const { patch, onChange } = bindings.config;
  return {
    pluginId: id,
    manifest,
    onDispose(cleanup) {
      if (signal.aborted) cleanup();
      else signal.addEventListener("abort", () => cleanup(), { once: true });
    },
    ipc: bindings.ipc,
    config: {
      get(key) {
        if (signal.aborted) throw new Error("插件已停止：" + id);
        const result = ipcRenderer.sendSync("BiliLoader.preloadConfig", id);
        if (result.error) throw new Error(result.error);
        return result.config[key];
      },
      set: (key, value) => patch({ [key]: value }),
      patch,
      onChange,
    },
    insertCSS(css) {
      if (signal.aborted) throw new Error("插件已停止：" + id);
      const key = webFrame.insertCSS(css);
      let active = true;
      function remove() {
        if (!active) return;
        active = false;
        signal.removeEventListener("abort", remove);
        webFrame.removeInsertedCSS(key);
      }
      signal.addEventListener("abort", remove, { once: true });
      return remove;
    },
  };
}

module.exports = async ({ plugins, pluginBindings, onPluginsStopped, management }, injectScripts, loadFunction) => {
  const controllers = new Map();
  const failed = new Set();
  function stop(id) {
    failed.add(id);
    controllers.get(id)?.abort();
    controllers.delete(id);
  }
  const unsubscribe = onPluginsStopped(ids => ids.forEach(stop));
  const lifetime = new AbortController();
  window.addEventListener("pagehide", () => {
    lifetime.abort();
    unsubscribe();
    for (const id of [...controllers.keys()].reverse()) stop(id);
  }, { once: true });

  const entries = [];
  for (const [index, plugin] of plugins.entries()) {
    if (lifetime.signal.aborted) return;
    const { id, manifest, preload, renderer } = plugin;
    const entry = { id, manifest, renderer, error: plugin.error };
    entries.push(entry);
    const dependency = manifest.dependencies?.find(dep => failed.has(dep));
    if (dependency) entry.error = "依赖预加载失败：" + dependency;
    if (entry.error || failed.has(id)) {
      stop(id);
      continue;
    }
    if (!preload && !renderer) continue;
    const controller = new AbortController();
    controllers.set(id, controller);
    const { signal } = controller;
    const bindings = pluginBindings(id, signal);
    if (renderer) Object.assign(entry, bindings);
    if (!preload) continue;
    try {
      const response = await fetch(`bililoader:///${preload}`, { signal });
      if (!response.ok) throw new Error("加载插件 preload 失败: HTTP " + response.status);
      const code = await response.text();
      if (signal.aborted) continue;
      const run = await loadFunction(FIRST_PLUGIN_WORLD + index, `(bridge => {
        const controller = new AbortController();
        bridge.onDispose(() => controller.abort());
        return (async ctx => {
          "use strict";
          ${code}
        })({ ...bridge, signal: controller.signal });
      })`);
      if (!signal.aborted) await run(preloadContext(plugin, bindings, signal));
    } catch (error) {
      if (signal.aborted) continue;
      stop(id);
      entry.error = "preload：" + (error.message || String(error));
      console.error("[BiliLoader] " + id, error);
    }
  }

  if (lifetime.signal.aborted) return;
  const scripts = ipcRenderer.sendSync("BiliLoader.getPageScripts");
  for (const script of scripts) {
    if (failed.has(script.id)) continue;
    try {
      await injectScripts(script);
    } catch (error) {
      stop(script.id);
      entries.find(entry => entry.id === script.id).error = "pageScripts：" + (error.message || String(error));
      console.error("[BiliLoader] 页面脚本执行失败", error);
    }
  }
  return { plugins: entries, onPluginsStopped, management };
};
