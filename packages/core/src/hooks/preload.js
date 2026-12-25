const { contextBridge, webFrame, ipcRenderer } = require("electron");

const isTrustedClientFrame = process.isMainFrame && (
  location.origin === "https://bilipc.bilibili.com" || location.protocol === "file:"
);
const isBilibiliWebFrame = location.protocol === "https:" && (
  location.hostname === "bilibili.com" || location.hostname.endsWith(".bilibili.com")
);

// 仅在受信任客户端主帧或 B 站网页帧内运行，第三方页面与未知来源不注入任何脚本。
if (!isTrustedClientFrame && !isBilibiliWebFrame) return;

async function injectWorldScripts(entries) {
  const activePluginIds = new Set();
  for (const { id, sources, config } of entries) {
    if (!id || !Array.isArray(sources) || sources.length === 0) continue;
    const init = `window.__bililoader_pluginConfig__ ??= {};
      window.__bililoader_pluginConfig__[${JSON.stringify(id)}] = ${JSON.stringify(config)};`;
    try {
      await webFrame.executeJavaScriptInIsolatedWorld(0, [{ code: [init, ...sources].join("\n;\n") }]);
      activePluginIds.add(id);
    } catch (error) {
      console.error(`[BiliLoader] 插件 ${id} 页面脚本执行失败`, error);
    }
  }
  return activePluginIds;
}

// 非受信任主帧（如直播间 iframe、活动页）仅注入只读 pageScripts，不暴露 BiliLoader API、插件 preload 或 renderer。
if (!isTrustedClientFrame) {
  const pageScripts = ipcRenderer.sendSync("BiliLoader.getPageScripts");
  if (Array.isArray(pageScripts) && pageScripts.length > 0) {
    injectWorldScripts(pageScripts).then((activePluginIds) => {
      if (activePluginIds.size === 0) return;
      ipcRenderer.on("BiliLoader.configChanged", (_event, pluginId, config) => {
        if (!pluginId || !activePluginIds.has(pluginId)) return;
        const code = `window.__bililoader_pluginConfig__=window.__bililoader_pluginConfig__||{};window.__bililoader_pluginConfig__[${JSON.stringify(pluginId)}]=${JSON.stringify(config)};`;
        webFrame.executeJavaScriptInIsolatedWorld(0, [{ code }]).catch(() => {});
      });
    }).catch((error) => console.error("[BiliLoader] 注入页面脚本失败", error));
  }
  return;
}

// 框架内部脚本执行
function runPreloadScript(content) {
  const fn = new Function(
    "require", "process", "Buffer", "global",
    "setImmediate", "clearImmediate", "exports", "module",
    content
  );
  const exports = {};
  const module = { exports };
  fn(require, process, Buffer, globalThis, setImmediate, clearImmediate, exports, module);
  return module.exports;
}

// 插件 preload 脚本执行
function runPluginPreloadScript(content, context) {
  const fn = new Function(
    "contextBridge", "webFrame", "ipcRenderer",
    "BiliLoader", "ctx",
    "exports", "module",
    content
  );
  const exports = {};
  const module = { exports };
  return fn(contextBridge, webFrame, ipcRenderer, globalThis.BiliLoader, context, exports, module);
}

// 先安装首屏过滤，再异步加载依赖 DOM、客户端桥接和 Vue 的插件。
async function loadPreload() {
  const isIndexPage = location.pathname === "/index.html"
    || (location.protocol === "file:" && location.pathname.endsWith("/index.html"));
  if (process.isMainFrame && isIndexPage) {
    const scripts = ipcRenderer.sendSync("BiliLoader.documentStart");
    if (Array.isArray(scripts) && scripts.length > 0) {
      await injectWorldScripts(scripts);
    }
  }

  const initRes = await fetch("bililoader://root/src/init/preload.js");
  if (!initRes.ok) throw new Error(`加载 init/preload.js 失败: HTTP ${initRes.status}`);
  const initialized = runPreloadScript(await initRes.text());
  if (initialized === false) return false;

  const loaderRes = await fetch("bililoader://root/src/plugin_loader/preload.js");
  if (!loaderRes.ok) throw new Error(`加载 plugin_loader/preload.js 失败: HTTP ${loaderRes.status}`);
  const loadPluginPreloads = runPreloadScript(await loaderRes.text());
  await loadPluginPreloads(runPluginPreloadScript);
  return true;
}

// 渲染插件依赖 preload 暴露的 API，两个事件的完成顺序不固定。
const domReady = new Promise(resolve => {
  document.addEventListener("DOMContentLoaded", resolve, { once: true });
});
Promise.all([domReady, loadPreload()]).then(([, ok]) => {
  if (ok === false) return;
  const script = document.createElement("script");
  script.type = "module";
  script.src = "bililoader://root/src/renderer.js";
  document.head.prepend(script);
}).catch(error => console.error("[BiliLoader] 加载 Preload 失败", error));
