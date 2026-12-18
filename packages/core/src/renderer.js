import { PluginRendererLoader } from "./plugin_loader/renderer.js";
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

  // 初始化插件 Renderer
  const loader = new PluginRendererLoader();
  await loader.initialize();

  async function loadPage(url) {
    await loader.onPageLoaded(url);
    if (isMainPage && url === location.href && url.includes("#/page/settings")) {
      const view = await PluginConfigView.createInstance();
      if (view) await loader.onSettingsPageLoaded(view);
    }
  }

  // 主界面：显示通知和设置页
  if (isMainPage) {
    await new Notification({
      title: "BiliLoader",
      content: `已激活 BiliLoader，共加载 ${Object.keys(BiliLoader.plugins).length} 个插件`,
    }).show();

    let lastUrl = location.href;

    navigation.addEventListener("navigatesuccess", async (event) => {
      const url = event.target.currentEntry.url;
      if (url === lastUrl) return;

      await loader.onPageUnloaded(lastUrl);
      lastUrl = url;
      await loadPage(url);
    });
  }

  // 所有页面都触发初始 onPageLoaded
  await loadPage(location.href);
})();
