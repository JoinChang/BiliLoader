const fs = require("fs");
const path = require("path");
const { ipcMain } = require("electron");
const { log } = require("../logger.js");
const { isPathWithin, isTrustedMainFrame, isBilibiliWebUrl } = require("../init/security.js");

const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const RESERVED_PLUGIN_IDS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
]);
const SOURCE_META_FILE = ".bililoader-source.json";

function isValidPluginId(id) {
  return typeof id === "string"
    && id.length > 0
    && id.length <= 128
    && PLUGIN_ID_RE.test(id)
    && !id.includes("..")
    && !id.endsWith(".")
    && !RESERVED_PLUGIN_IDS.has(id)
    && !WINDOWS_RESERVED_NAME_RE.test(id);
}

function resolveSafePluginSubpath(pluginPath, relativePath) {
  if (typeof relativePath !== "string" || !relativePath.trim() || relativePath.includes("\0")) return null;
  const root = path.resolve(pluginPath);
  const resolved = path.resolve(root, relativePath);
  if (!isPathWithin(resolved, root)) return null;
  try {
    if (fs.existsSync(resolved)) {
      if (fs.lstatSync(resolved).isSymbolicLink()) return null;
      if (!isPathWithin(fs.realpathSync(resolved), fs.realpathSync(root))) return null;
    }
  } catch {
    return null;
  }
  return resolved;
}

// 获取插件目录路径列表
function getPluginPaths(basePath) {
  if (!fs.existsSync(basePath)) {
    log("插件目录不存在，正在创建:", basePath);
    try {
      fs.mkdirSync(basePath, { recursive: true });
      log("插件目录创建成功。");
    } catch (err) {
      log("插件目录创建失败:", err.message);
      return [];
    }
  }

  return fs.readdirSync(basePath, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith("."))
    .map(entry => path.join(basePath, entry.name));
}

// 获取插件 manifest 内容
function getPluginManifest(pluginPath) {
  const manifestPath = path.join(pluginPath, "manifest.json");

  try {
    const data = fs.readFileSync(manifestPath, "utf-8");
    return JSON.parse(data);
  } catch (err) {
    log(`插件缺失或无效的 manifest: ${pluginPath}`);
    return null;
  }
}

function readPluginSourceMeta(pluginPath) {
  const metaPath = path.join(pluginPath, SOURCE_META_FILE);
  try {
    if (!fs.existsSync(metaPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

// 检查文件是否存在且是文件
function safeFile(filePath) {
  if (!filePath) return null;
  try {
    const stat = fs.lstatSync(filePath);
    return !stat.isSymbolicLink() && stat.isFile() ? filePath : null;
  } catch {
    return null;
  }
}

function buildPluginEntry(pluginPath, manifest, source) {
  const injects = manifest.injects || {};
  const pluginId = manifest.id;
  const assetsDir = manifest.assets
    ? resolveSafePluginSubpath(pluginPath, manifest.assets)
    : null;

  return {
    manifest,
    source,
    overridesBuiltin: false,
    installSource: source === "user" ? readPluginSourceMeta(pluginPath) : null,
    path: {
      plugin: pluginPath,
      data: path.join(BiliLoader.path.data, pluginId),
      assets: assetsDir && fs.existsSync(assetsDir) ? assetsDir : null,
      injects: {
        main: safeFile(resolveSafePluginSubpath(pluginPath, injects.main)),
        preload: safeFile(resolveSafePluginSubpath(pluginPath, injects.preload)),
        renderer: safeFile(resolveSafePluginSubpath(pluginPath, injects.renderer)),
        pageScripts: (Array.isArray(injects.pageScripts) ? injects.pageScripts : [])
          .map(p => safeFile(resolveSafePluginSubpath(pluginPath, p)))
          .filter(Boolean),
      }
    }
  };
}

// 扫描所有已安装插件（profile 用户插件优先于内置插件）
function scanAllPlugins() {
  const plugins = Object.create(null);
  const builtinIds = new Set();

  const sources = [
    { dir: BiliLoader.path.builtinPlugins, source: "builtin" },
    { dir: BiliLoader.path.plugins, source: "user" },
  ];

  for (const { dir, source } of sources) {
    if (!dir) continue;
    for (const pluginPath of getPluginPaths(dir)) {
      const manifest = getPluginManifest(pluginPath);
      if (!manifest || !isValidPluginId(manifest.id)) continue;

      if (source === "builtin") {
        builtinIds.add(manifest.id);
        plugins[manifest.id] = buildPluginEntry(pluginPath, manifest, "builtin");
      } else {
        const entry = buildPluginEntry(pluginPath, manifest, "user");
        if (builtinIds.has(manifest.id)) {
          entry.overridesBuiltin = true;
        }
        plugins[manifest.id] = entry;
      }
    }
  }

  return plugins;
}

// 获取所有待加载插件信息（按依赖拓扑排序，排除已禁用插件）
function getPlugins(disabledSet = new Set()) {
  const allPlugins = scanAllPlugins();
  const enabledPlugins = Object.create(null);

  for (const [id, plugin] of Object.entries(allPlugins)) {
    if (disabledSet.has(id)) {
      log("跳过已禁用插件:", plugin.manifest.name || id);
      continue;
    }
    log("发现插件:", plugin.manifest.name || id);
    enabledPlugins[id] = plugin;
  }

  // 按依赖关系排序（拓扑排序）
  const sorted = Object.create(null);
  const visited = new Set();

  function visit(id) {
    if (visited.has(id)) return;
    visited.add(id);
    const deps = enabledPlugins[id]?.manifest?.dependencies || [];
    for (const dep of deps) {
      if (Object.hasOwn(enabledPlugins, dep)) visit(dep);
      else log(`插件 ${id} 依赖 ${dep} 未找到`);
    }
    sorted[id] = enabledPlugins[id];
  }

  for (const id of Object.keys(enabledPlugins)) visit(id);
  return sorted;
}

const earlyScripts = [];
const pageScriptEntries = [];

ipcMain.on("BiliLoader.documentStart", event => {
  if (!isTrustedMainFrame(event)) {
    event.returnValue = [];
    return;
  }
  event.returnValue = earlyScripts.map(script => ({
    ...script, config: BiliLoader.api.readConfig(script.id),
  }));
});

ipcMain.on("BiliLoader.getPageScripts", event => {
  if (!isTrustedMainFrame(event) && !isBilibiliWebUrl(event.senderFrame?.url)) {
    event.returnValue = [];
    return;
  }
  event.returnValue = pageScriptEntries.map(script => ({
    ...script, config: BiliLoader.api.readConfig(script.id),
  }));
});

// 启动插件加载流程
function loadPluginsIfEnabled() {
  const globalConfig = BiliLoader.api.readConfig();

  if (!globalConfig?.enabled) {
    log("插件功能未启用");
    return;
  }

  log("开始加载插件...");
  const disabledSet = new Set(Array.isArray(globalConfig.disabledPlugins) ? globalConfig.disabledPlugins : []);
  const plugins = getPlugins(disabledSet);

  if (Object.keys(plugins).length === 0) {
    log("没有可用插件");
    return;
  }

  BiliLoader.plugins = plugins;
  // 在主进程缓存首屏脚本，页面启动时只需同步获取一次脚本和当前配置。
  for (const [id, plugin] of Object.entries(plugins)) {
    const scripts = plugin.manifest.injects?.documentStart;
    if (scripts?.length) {
      try {
        const sources = scripts.map(file => {
          const safe = resolveSafePluginSubpath(plugin.path.plugin, file);
          if (!safe) throw new Error(`首屏脚本路径非法: ${file}`);
          return fs.readFileSync(safe, "utf8");
        });
        earlyScripts.push({ id, sources });
      } catch (error) {
        log(`插件 ${id} 首屏脚本读取失败: ${error.message}`);
        BiliLoader.pluginErrors[id] = error.message;
      }
    }

    const pageScripts = plugin.manifest.injects?.pageScripts;
    if (pageScripts?.length) {
      try {
        const sources = pageScripts.map(file => {
          const safe = resolveSafePluginSubpath(plugin.path.plugin, file);
          if (!safe) throw new Error(`页面脚本路径非法: ${file}`);
          return fs.readFileSync(safe, "utf8");
        });
        pageScriptEntries.push({ id, sources });
      } catch (error) {
        log(`插件 ${id} 页面脚本读取失败: ${error.message}`);
        BiliLoader.pluginErrors[id] = error.message;
      }
    }
  }
  log(`插件加载完成，共 ${Object.keys(plugins).length} 个插件`);
}

module.exports = {
  SOURCE_META_FILE,
  isValidPluginId,
  resolveSafePluginSubpath,
  getPluginManifest,
  scanAllPlugins,
  loadPluginsIfEnabled,
};
