const { contextBridge, ipcRenderer, webFrame } = require("electron");

module.exports = async (runPluginPreloadScript) => {
  const preloadErrors = {};
  const stopped = new Set();
  const controllers = new Map();
  function stop(id) {
    stopped.add(id);
    controllers.get(id)?.abort();
    controllers.delete(id);
  }
  const unsubscribe = BiliLoader.api.onPluginsStopped(ids => ids.forEach(stop));
  window.addEventListener("pagehide", () => {
    unsubscribe();
    for (const id of [...controllers.keys()].reverse()) stop(id);
  }, { once: true });

  for (const pluginId of BiliLoader.pluginOrder) {
    const plugin = BiliLoader.plugins[pluginId];
    if (BiliLoader.pluginErrors[pluginId] || stopped.has(pluginId)) continue;
    const failed = plugin.manifest.dependencies?.find(id => preloadErrors[id]);
    if (failed) {
      preloadErrors[pluginId] = { message: "依赖预加载失败：" + failed };
      continue;
    }
    const preloadPath = plugin.path?.injects?.preload;
    if (preloadPath) {
      try {
        const response = await fetch(`bililoader:///${preloadPath}`);
        if (!response.ok) throw new Error(`加载插件 preload 失败: HTTP ${response.status}`);
        const code = await response.text();
        if (stopped.has(pluginId)) continue;
        const controller = new AbortController();
        controllers.set(pluginId, controller);
        const { signal } = controller;
        await runPluginPreloadScript(code, {
          pluginId,
          manifest: plugin.manifest,
          signal,
          onDispose(cleanup) {
            if (signal.aborted) cleanup();
            else signal.addEventListener("abort", () => cleanup(), { once: true });
          },
          ipc: {
            invoke: (method, ...args) => ipcRenderer.invoke("BiliLoader.plugin." + pluginId, method, ...args),
          },
          config: {
            get: key => ipcRenderer.sendSync("BiliLoader.readPluginConfig", pluginId)[key],
            set: (key, value) => BiliLoader.api.patchConfig(pluginId, { [key]: value }),
            patch: changes => BiliLoader.api.patchConfig(pluginId, changes),
            onChange(listener) {
              if (signal.aborted) throw new Error("插件已停止：" + pluginId);
              const off = BiliLoader.api.onConfigChanged((id, config) => {
                if (id === pluginId) listener(config);
              });
              signal.addEventListener("abort", off, { once: true });
              return () => {
                signal.removeEventListener("abort", off);
                off();
              };
            },
          },
        });
      } catch (e) {
        stop(pluginId);
        preloadErrors[pluginId] = { message: e.message || "Unknown error", stack: e.stack || "" };
      }
    }
  }

  // pageScripts：由主进程统一读取并注入 config + 脚本到 page world
  const pageScripts = ipcRenderer.sendSync("BiliLoader.getPageScripts");
  if (Array.isArray(pageScripts)) {
    for (const { id, sources, config } of pageScripts) {
      if (!id || stopped.has(id) || preloadErrors[id] || !Array.isArray(sources) || sources.length === 0) continue;
      try {
        const configCode = `window.__bililoader_pluginConfig__=window.__bililoader_pluginConfig__||{};window.__bililoader_pluginConfig__[${JSON.stringify(id)}]=${JSON.stringify(config)};`;
        await webFrame.executeJavaScriptInIsolatedWorld(0, [
          { code: configCode },
          ...sources.map((code) => ({ code })),
        ]);
      } catch (e) {
        stop(id);
        preloadErrors[id] = { message: e.message || "Unknown error", stack: e.stack || "" };
      }
    }
  }

  contextBridge.exposeInMainWorld("BiliLoaderPreloadErrors", preloadErrors);

  // 配置变更广播（仅同步插件级配置到 page world，不同步框架全局配置）
  ipcRenderer.on("BiliLoader.configChanged", (_event, pluginId, config) => {
    if (!pluginId || stopped.has(pluginId) || BiliLoader.pluginErrors[pluginId]) return;
    const code = `window.__bililoader_pluginConfig__=window.__bililoader_pluginConfig__||{};window.__bililoader_pluginConfig__[${JSON.stringify(pluginId)}]=${JSON.stringify(config)};`;
    webFrame.executeJavaScriptInIsolatedWorld(0, [{ code }]);
  });
};
