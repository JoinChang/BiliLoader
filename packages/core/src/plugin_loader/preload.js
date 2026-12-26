const { ipcRenderer, webFrame } = require("electron");

// 0 是客户端页面，999 是 Electron 的 preload。插件各自在独立上下文执行。
const FIRST_PLUGIN_WORLD = 1000;

function preloadContext(plugin, bindings, signal) {
  const { id, manifest } = plugin;
  async function patch(changes) {
    await bindings.config.patch(changes);
  }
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
      onChange(listener) {
        return bindings.config.onChange((config, keys) => {
          for (const key of keys) listener(key, config[key]);
        });
      },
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

module.exports = ({ plugins, pluginBindings, onPluginsStopped, management }, injectScripts, loadFunction, earlyErrors) => {
  const controllers = new Map();
  const jobs = new Map();
  function stop(id) {
    controllers.get(id)?.abort();
    controllers.delete(id);
  }

  async function prepare(plugin, index, bindings, signal) {
    const { id, manifest, preload } = plugin;
    if (plugin.error) return plugin.error;
    if (earlyErrors.has(id)) return "documentStart：" + earlyErrors.get(id);
    for (const dep of manifest.dependencies || []) {
      if (await jobs.get(dep)) return "依赖预加载失败：" + dep;
    }
    if (signal.aborted) return "插件已停止";
    if (preload) {
      // 让隔离环境中的相对 import() 以插件入口为基准。
      const url = "bililoader:///" + preload.replaceAll("\\", "/");
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error("加载插件 preload 失败: HTTP " + response.status);
      const code = await response.text();
      if (signal.aborted) return "插件已停止";
      const run = await loadFunction(FIRST_PLUGIN_WORLD + index, `(bridge => {
        const controller = new AbortController();
        bridge.onDispose(() => controller.abort());
        return (async ctx => {
          "use strict";
          ${code}
        })({ ...bridge, signal: controller.signal });
      })`, url);
      if (!signal.aborted) await run(preloadContext(plugin, bindings, signal));
    }
    if (!signal.aborted && manifest.injects?.pageScripts?.length) {
      // 预加载可能刚更新过配置，执行前再获取当前插件的脚本和快照。
      const [script] = ipcRenderer.sendSync("BiliLoader.getPageScripts", id);
      if (script) await injectScripts(script);
    }
    return null;
  }

  // 主进程已按依赖排序。独立插件并行启动，依赖插件等待上游的页面脚本执行成功。
  const entries = plugins.map((plugin, index) => {
    const { id, manifest, renderer } = plugin;
    const controller = new AbortController();
    controllers.set(id, controller);
    const { signal } = controller;
    const bindings = pluginBindings(id, signal);
    const stopped = new Promise(resolve => {
      signal.addEventListener("abort", () => resolve("插件已停止"), { once: true });
    });
    const job = Promise.race([prepare(plugin, index, bindings, signal), stopped])
      .catch(error => {
        console.error("[BiliLoader] " + id, error);
        return "预加载失败：" + (error.message || String(error));
      })
      .then(error => {
        if (error) stop(id);
        return error;
      });
    jobs.set(id, job);
    const entry = { id, manifest, renderer, ready: () => job };
    if (renderer) Object.assign(entry, bindings);
    return entry;
  });
  const unsubscribe = onPluginsStopped(ids => ids.forEach(stop));
  window.addEventListener("pagehide", () => {
    unsubscribe();
    for (const id of [...controllers.keys()].reverse()) stop(id);
  }, { once: true });
  return { plugins: entries, onPluginsStopped, management };
};
