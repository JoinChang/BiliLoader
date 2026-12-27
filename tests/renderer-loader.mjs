import { EventEmitter } from "node:events";
import { pathToFileURL } from "node:url";

// 代替依赖客户端 Vue 的页面入口，接收 preload 交给渲染进程的运行时。
export const renderer = new EventEmitter();
export function start(runtime) {
  renderer.emit("start", runtime);
}

// 客户端把渲染脚本和 preload 动态导入的模块作为 ES 模块加载。
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "bililoader://root/src/renderer.js") {
    return { url: import.meta.url, shortCircuit: true };
  }
  const prefix = "bililoader:///";
  if (specifier.startsWith(prefix)) {
    specifier = pathToFileURL(specifier.slice(prefix.length)).href;
  }
  const resolved = await nextResolve(specifier, context);
  if (resolved.url.endsWith(".js") && resolved.url.startsWith("file:")) {
    resolved.format = "module";
  }
  return resolved;
}
