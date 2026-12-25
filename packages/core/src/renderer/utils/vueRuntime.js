/**
 * 提取页面 Vue Runtime 并挂载到 window.Vue
 *
 * 旧版（<= 1.16.x）: runtime-dom.esm-bundler.js 独立存在，直接 import
 * 新版（>= 1.17.x）: Vue 内联打包，导出名被压缩
 *   → 本地内置 mergeProps 等纯工具函数，不依赖外部 CDN 动态代码
 *   → 页面 Vue chunk 提供 createApp/h/ref/reactive/Fragment 核心函数
 *   → render polyfill 注入页面 app context
 */

const LEGACY_CDN_CACHE_PREFIX = "bl-vue-cdn-";

function normalizeClass(value) {
  let res = "";
  if (typeof value === "string") {
    res = value;
  } else if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const normalized = normalizeClass(value[i]);
      if (normalized) res += normalized + " ";
    }
  } else if (value && typeof value === "object") {
    for (const key in value) {
      if (Object.prototype.hasOwnProperty.call(value, key) && value[key]) {
        res += key + " ";
      }
    }
  }
  return res.trim();
}

function parseStringStyle(cssText) {
  const ret = {};
  for (const item of cssText.split(";")) {
    if (!item) continue;
    const idx = item.indexOf(":");
    if (idx <= 0) continue;
    const key = item.slice(0, idx).trim();
    const val = item.slice(idx + 1).trim();
    if (key && key !== "__proto__" && key !== "constructor" && key !== "prototype") {
      ret[key] = val;
    }
  }
  return ret;
}

function normalizeStyle(value) {
  if (Array.isArray(value)) {
    const res = {};
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      const normalized = typeof item === "string" ? parseStringStyle(item) : normalizeStyle(item);
      if (normalized && typeof normalized === "object") {
        for (const key in normalized) {
          if (Object.prototype.hasOwnProperty.call(normalized, key)) {
            res[key] = normalized[key];
          }
        }
      }
    }
    return res;
  }
  if (typeof value === "string" || (value && typeof value === "object")) {
    return value;
  }
  return undefined;
}

export function mergeProps(...args) {
  const ret = {};
  for (let i = 0; i < args.length; i++) {
    const toMerge = args[i];
    if (!toMerge || typeof toMerge !== "object") continue;
    for (const key in toMerge) {
      if (!Object.prototype.hasOwnProperty.call(toMerge, key)) continue;
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      if (key === "class") {
        if (ret.class !== toMerge.class) {
          ret.class = normalizeClass([ret.class, toMerge.class]);
        }
      } else if (key === "style") {
        ret.style = normalizeStyle([ret.style, toMerge.style]);
      } else if (/^on[^a-z]/.test(key)) {
        const existing = ret[key];
        const incoming = toMerge[key];
        if (incoming && existing !== incoming && !(Array.isArray(existing) && existing.includes(incoming))) {
          ret[key] = existing ? [].concat(existing, incoming) : incoming;
        }
      } else if (key !== "") {
        ret[key] = toMerge[key];
      }
    }
  }
  return ret;
}

function nextTick(fn) {
  const p = Promise.resolve();
  return fn ? p.then(fn) : p;
}

function cleanupLegacyCdnCache() {
  try {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(LEGACY_CDN_CACHE_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch {}
}

async function findVueChunk() {
  const entry = document.querySelector("head>script[crossorigin]")?.src;
  if (!entry) throw new Error("Entry script not found");

  const entryResp = await fetch(entry);
  if (!entryResp.ok) throw new Error(`Entry script fetch failed: HTTP ${entryResp.status}`);
  const entryText = await entryResp.text();
  const resolveURL = (file) => entry.replace(/[^/]+$/, file);

  // 主界面: dynamic import("./index.xxx.js") 再跳转到二级 chunk
  // 播放器: 直接 static import from"./index.xxx.js"
  const dynamicMatch = entryText.match(/import\("\.\/(index\.[0-9a-z]{8}\.js).+?\1"/);
  const staticMatch = entryText.match(/from"\.\/(index\.[0-9a-z]{8}\.js)"/);
  const firstChunk = dynamicMatch?.[1] || staticMatch?.[1];
  if (!firstChunk) throw new Error("Vue chunk not found");

  const chunkResp = await fetch(resolveURL(firstChunk));
  if (!chunkResp.ok) throw new Error(`Vue chunk fetch failed: HTTP ${chunkResp.status}`);
  const chunkText = await chunkResp.text();

  // 从行首匹配旧版独立的 runtime-dom，避免在播放器的长行里逐字符重试。
  const legacyMatch = chunkText.match(/^(.+?runtime-dom\.esm-bundler.+?;)/m);
  if (legacyMatch) return { legacy: true, importLine: legacyMatch[1] };

  // 新版: 如果当前 chunk 就包含 __v_isVNode（是 Vue chunk），直接用
  if (chunkText.includes('__v_isVNode')) {
    return { legacy: false, url: resolveURL(firstChunk) };
  }

  // 否则找二级 chunk
  const secondMatch = chunkText.match(/from"\.\/((index)\.[0-9a-z]{8}\.js)"/);
  return { legacy: false, url: resolveURL(secondMatch ? secondMatch[1] : firstChunk) };
}

function parseExports(source) {
  const str = source.match(/export\{([^}]+)\}/)?.[1] || "";
  const entries = str.split(',').map(p => {
    const m = p.trim().match(/(\w+)\s+as\s+(\w+)/);
    return m ? [m[1], m[2]] : null;
  }).filter(Boolean);
  const find = (name) => entries.find(([n]) => n === name)?.[1];
  return { entries, find };
}

function findPageVueAPIs(source, mod, { find, entries }) {
  const result = {};

  // createApp
  const ca = source.match(/(\w+)\s*=\s*\(\.\.\.(\w+)\)\s*=>\s*\{[^}]*createApp/);
  if (ca) { const ex = find(ca[1]); if (ex) result.createApp = mod[ex]; }

  // 只匹配 createVNode，逐个试调页面导出的函数会触发登录等业务请求。
  for (const [, exported] of entries) {
    const fn = mod[exported];
    if (typeof fn !== 'function') continue;
    const body = Function.prototype.toString.call(fn);
    if (body.includes('.__vccOpts') && body.includes('.patchFlag')) {
      result.h = result.createVNode = fn;
      break;
    }
  }

  // ref
  const rc = source.match(/class\s+(\w+)\s*\{[^}]*\.__v_isRef=!0/);
  if (rc) {
    const factory = source.match(new RegExp(`function\\s+(\\w+)\\s*\\([^)]*\\)\\s*\\{[^}]*new ${rc[1]}`));
    if (factory) {
      const wrappers = [...source.matchAll(new RegExp(`function\\s+(\\w+)\\s*\\(\\w+\\)\\s*\\{return\\s+${factory[1]}\\(`, 'g'))];
      for (const wm of wrappers) {
        const ex = find(wm[1]);
        if (ex && typeof mod[ex] === 'function') { result.ref = mod[ex]; break; }
      }
      if (!result.ref) {
        const ex = find(factory[1]);
        if (ex && typeof mod[ex] === 'function') result.ref = mod[ex];
      }
    }
  }

  // reactive
  const pi = source.indexOf('new Proxy(');
  if (pi !== -1) {
    const before = source.substring(Math.max(0, pi - 1000), pi);
    const fns = [...before.matchAll(/function\s+(\w+)\s*\(\w+(?:,\w+)*\)\s*\{/g)];
    const cro = fns.length ? fns[fns.length - 1][1] : null;
    if (cro) {
      const rm = source.match(new RegExp(`function\\s+(\\w+)\\s*\\(\\w+\\)\\s*\\{return\\s+${cro}\\(`));
      if (rm) { const ex = find(rm[1]); if (ex && typeof mod[ex] === 'function') result.reactive = mod[ex]; }
    }
  }

  // Fragment
  if (result.h) {
    for (const [, exported] of entries) {
      if (typeof mod[exported] !== 'symbol') continue;
      try {
        const vnode = result.h(mod[exported], null, [result.h('span')]);
        if (vnode?.__v_isVNode && Array.isArray(vnode.children) && vnode.children.length === 1) {
          result.Fragment = mod[exported];
          break;
        }
      } catch { }
    }
  }

  return result;
}

function createRenderPolyfill(createAppFn) {
  return (vnode, container) => {
    if (vnode === null) {
      if (container.__bl_app) {
        container.__bl_app.unmount();
        container.__bl_el?.remove();
        container.__bl_app = container.__bl_el = null;
      }
    } else {
      const el = document.createElement('div');
      container.appendChild(el);
      const app = createAppFn({ render: () => vnode });
      const pageApp = document.querySelector('#app')?.__vue_app__;
      if (pageApp) {
        app._context.components = pageApp._context.components;
        app._context.directives = pageApp._context.directives;
        app._context.provides = pageApp._context.provides;
      }
      app.mount(el);
      container.__bl_app = app;
      container.__bl_el = el;
    }
  };
}

export async function getVueRuntime() {
  try {
    cleanupLegacyCdnCache();
    const chunk = await findVueChunk();

    if (chunk.legacy) {
      const line = chunk.importLine.replace("./", `${location.origin}/assets/`);
      const names = [...line.matchAll(/[\s,{]([\w$]+)(?:\s+as\s+([\w$]+))?/g)];
      const exports = names.map(([, a, b]) => `  ${(b || a).replace(/\$\w+/, "")}: ${b || a},`).join("\n");
      const blob = new Blob([`${line}\nwindow.Vue = {\n${exports}\n};\nglobalThis.Vue = window.Vue;`], { type: "text/javascript" });
      const url = URL.createObjectURL(blob);
      const script = Object.assign(document.createElement("script"), { type: "module", src: url });
      document.head.appendChild(script);
      return new Promise((resolve, reject) => {
        script.onload = () => { URL.revokeObjectURL(url); resolve(null); };
        script.onerror = reject;
      });
    }

    const [source, pageMod] = await Promise.all([
      fetch(chunk.url).then(r => {
        if (!r.ok) throw new Error(`Vue chunk fetch failed: HTTP ${r.status}`);
        return r.text();
      }),
      import(chunk.url),
    ]);

    const exportTable = parseExports(source);
    const pageAPIs = findPageVueAPIs(source, pageMod, exportTable);

    const Vue = { mergeProps, nextTick, ...pageAPIs };
    Vue.render = createRenderPolyfill(Vue.createApp);

    const expected = ['h', 'createApp', 'ref', 'reactive', 'Fragment'];
    const found = expected.filter(k => pageAPIs[k]);
    const missing = expected.filter(k => !pageAPIs[k]);
    if (missing.length) console.warn(`[BiliLoader] Vue API 未找到: ${missing.join(', ')}`);
    console.log(`[BiliLoader] Vue runtime loaded (${found.join(', ')})`);

    window.Vue = Vue;
    globalThis.Vue = Vue;
    return null;
  } catch (error) {
    console.error("[BiliLoader] Error loading Vue runtime:", error);
    throw error;
  }
}
