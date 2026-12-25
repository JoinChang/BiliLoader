const { contextBridge, ipcRenderer, webFrame } = require("electron");

module.exports = async (runPluginPreloadScript) => {
  const preloadErrors = {};

  for (const [pluginId, plugin] of Object.entries(BiliLoader.plugins)) {
    // 插件 preload（受限环境：只能访问 contextBridge/webFrame/ipcRenderer/BiliLoader）
    const preloadPath = plugin.path?.injects?.preload;
    if (preloadPath) {
      try {
        const response = await fetch(`local:///${preloadPath}`);
        if (!response.ok) throw new Error(`加载插件 preload 失败: HTTP ${response.status}`);
        const code = await response.text();
        runPluginPreloadScript(code);
      } catch (e) {
        preloadErrors[pluginId] = { message: e.message || "Unknown error", stack: e.stack || "" };
      }
    }
  }

  // pageScripts：由主进程统一读取并注入 config + 脚本到 page world
  const pageScripts = ipcRenderer.sendSync("BiliLoader.getPageScripts");
  if (Array.isArray(pageScripts)) {
    for (const { id, sources, config } of pageScripts) {
      if (!id || !Array.isArray(sources) || sources.length === 0) continue;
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
