// Linux 移植版按会话注册脚本，同一会话还包含站外页面。
if (process.platform === "linux" && location.protocol !== "file:" && location.origin !== "https://bilipc.bilibili.com") return;

// 框架内部脚本执行
Object.defineProperty(globalThis, "runPreloadScript", {
  configurable: false,
  value: (content) => {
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
});

// 插件 preload 脚本执行
const { contextBridge, webFrame, ipcRenderer } = require("electron");
Object.defineProperty(globalThis, "runPluginPreloadScript", {
  configurable: false,
  value: (content) => {
    const fn = new Function(
      "contextBridge", "webFrame", "ipcRenderer",
      "BiliLoader",
      "exports", "module",
      content
    );
    const exports = {};
    const module = { exports };
    return fn(contextBridge, webFrame, ipcRenderer, globalThis.BiliLoader, exports, module);
  }
});

// 先安装首屏过滤，再异步加载依赖 DOM、客户端桥接和 Vue 的插件。
async function loadPreload() {
  if (process.isMainFrame && location.pathname === "/index.html") {
    const scripts = ipcRenderer.sendSync("BiliLoader.documentStart");
    for (const { id, sources, config } of scripts) {
      const init = `window.__bililoader_pluginConfig__ ??= {};
        window.__bililoader_pluginConfig__[${JSON.stringify(id)}] = ${JSON.stringify(config)};`;
      try {
        await webFrame.executeJavaScriptInIsolatedWorld(0, [{ code: [init, ...sources].join("\n;\n") }]);
      } catch (error) {
        console.error(`[BiliLoader] 插件 ${id} 首屏脚本执行失败`, error);
      }
    }
  }

  runPreloadScript(await (await fetch(`local://root/src/init/preload.js`)).text());
  return runPreloadScript(await (await fetch(`local://root/src/plugin_loader/preload.js`)).text());
}

// 渲染插件依赖 preload 暴露的 API，两个事件的完成顺序不固定。
const domReady = new Promise(resolve => {
  document.addEventListener("DOMContentLoaded", resolve, { once: true });
});
Promise.all([domReady, loadPreload()]).then(() => {
  const script = document.createElement("script");
  script.type = "module";
  script.src = "local://root/src/renderer.js";
  document.head.prepend(script);
}).catch(error => console.error("[BiliLoader] 加载 Preload 失败", error));
