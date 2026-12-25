import { PluginRendererLoader, rendererErrors } from "./plugin_loader/renderer.js";
import { PluginConfigView } from "./renderer/views/PluginConfigView.js";
import { Notification } from "./renderer/components/index.js";

import { getVueRuntime } from "./renderer/utils/vueRuntime.js";
import Components from "./renderer/components/index.js";
import "./renderer/utils/assets.js";

window.BiliComponents = Object.freeze(Components);

(async () => {
  const isMainPage = location.pathname.endsWith("/index.html");
  const isPlayerPage = location.pathname.endsWith("/player.html");

  // 加载 Vue 运行时
  if (isMainPage || isPlayerPage) {
    try {
      await getVueRuntime();
      console.log("[Renderer] Vue Runtime Loaded");
    } catch (e) {
      console.warn("[Renderer] Vue Runtime 加载失败:", e.message);
    }
  }

  const loader = new PluginRendererLoader();
  const ready = loader.initialize();
  let requested;
  function navigate(url) {
    if (requested?.url === url) return;
    requested?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    const settings = isMainPage && url.includes("#/page/settings");
    const view = settings ? PluginConfigView.createInstance(signal).catch(error => {
      console.error("[BiliLoader] 设置页初始化失败", error);
      return null;
    }) : null;
    requested = { url, controller };
    return loader.navigate({ url, signal, view }).catch(error => {
      console.error("[BiliLoader] 页面加载失败", error);
    });
  }

  if (isMainPage) {
    navigation.addEventListener("navigatesuccess", event => navigate(event.target.currentEntry.url));
    ready.then(() => {
      const count = BiliLoader.pluginOrder.filter(id => !BiliLoader.pluginErrors[id] && !rendererErrors[id]).length;
      return new Notification({
        title: "BiliLoader",
        content: `已激活 BiliLoader，共加载 ${count} 个插件`,
      }).show();
    }).catch(error => console.warn("[BiliLoader] 启动通知失败", error));
  }

  window.addEventListener("pagehide", () => {
    requested?.controller.abort();
    loader.dispose();
  }, { once: true });
  await navigate(location.href);
})();
