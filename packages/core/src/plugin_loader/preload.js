const { contextBridge, ipcRenderer, webFrame } = require("electron");

module.exports = async (runPluginPreloadScript) => {
  const preloadErrors = {};

  for (const pluginId of BiliLoader.pluginOrder) {
    const plugin = BiliLoader.plugins[pluginId];
    if (BiliLoader.pluginErrors[pluginId]) continue;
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
        await runPluginPreloadScript(code, {
          pluginId,
          manifest: plugin.manifest,
          ipc: {
            invoke: (method, ...args) => ipcRenderer.invoke("BiliLoader.plugin." + pluginId, method, ...args),
          },
          config: {
            get: key => ipcRenderer.sendSync("BiliLoader.readPluginConfig", pluginId)[key],
            set: (key, value) => BiliLoader.api.patchConfig(pluginId, { [key]: value }),
            patch: changes => BiliLoader.api.patchConfig(pluginId, changes),
            onChange(listener) {
              const receive = (_event, id, config) => {
                if (id === pluginId) listener(config);
              };
              ipcRenderer.on("BiliLoader.configChanged", receive);
              return () => ipcRenderer.removeListener("BiliLoader.configChanged", receive);
            },
          },
        });
      } catch (e) {
        preloadErrors[pluginId] = { message: e.message || "Unknown error", stack: e.stack || "" };
      }
    }
  }

  // pageScripts：由主进程统一读取并注入 config + 脚本到 page world
  const pageScripts = ipcRenderer.sendSync("BiliLoader.getPageScripts");
  if (Array.isArray(pageScripts)) {
    for (const { id, sources, config } of pageScripts) {
      if (!id || preloadErrors[id] || !Array.isArray(sources) || sources.length === 0) continue;
      try {
        const configCode = `window.__bililoader_pluginConfig__=window.__bililoader_pluginConfig__||{};window.__bililoader_pluginConfig__[${JSON.stringify(id)}]=${JSON.stringify(config)};`;
        await webFrame.executeJavaScriptInIsolatedWorld(0, [
          { code: configCode },
          ...sources.map((code) => ({ code })),
        ]);
      } catch (e) {
        preloadErrors[id] = { message: e.message || "Unknown error", stack: e.stack || "" };
      }
    }
  }

  contextBridge.exposeInMainWorld("BiliLoaderPreloadErrors", preloadErrors);

  // 配置变更广播（仅同步插件级配置到 page world，不同步框架全局配置）
  ipcRenderer.on("BiliLoader.configChanged", (_event, pluginId, config) => {
    if (!pluginId) return;
    const code = `window.__bililoader_pluginConfig__=window.__bililoader_pluginConfig__||{};window.__bililoader_pluginConfig__[${JSON.stringify(pluginId)}]=${JSON.stringify(config)};`;
    webFrame.executeJavaScriptInIsolatedWorld(0, [{ code }]);
  });
};
