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

function readPluginFiles(pluginPath, manifest) {
  if (!isValidPluginId(manifest?.id)) throw new Error("插件 ID 无效");
  if (manifest.manifest_version !== undefined && manifest.manifest_version !== 1) {
    throw new Error("不支持的 manifest_version");
  }
  if (typeof manifest.name !== "string" || !manifest.name.trim()) throw new Error("插件名称无效");
  if (manifest.version !== undefined && typeof manifest.version !== "string") throw new Error("插件版本无效");
  if (manifest.frames !== undefined && !["main", "all"].includes(manifest.frames)) {
    throw new Error("frames 必须是 main 或 all");
  }
  const { dependencies = [], injects = {} } = manifest;
  if (!Array.isArray(dependencies) || !dependencies.every(isValidPluginId)) {
    throw new Error("manifest.json 中的 dependencies 必须是有效插件 ID 组成的数组");
  }
  if (!injects || typeof injects !== "object" || Array.isArray(injects)) {
    throw new Error("manifest.json 中的 injects 必须是对象");
  }
  function file(value, field) {
    const resolved = safeFile(resolveSafePluginSubpath(pluginPath, value));
    if (!resolved) throw new Error(`manifest.json 的 ${field} 文件不存在或路径非法`);
    return resolved;
  }

  const paths = {};
  for (const key of ["main", "preload", "renderer"]) {
    paths[key] = injects[key] === undefined ? null : file(injects[key], "injects." + key);
  }
  for (const key of ["documentStart", "pageScripts"]) {
    const files = injects[key] === undefined ? [] : injects[key];
    if (!Array.isArray(files)) throw new Error(`injects.${key} 必须是数组`);
    paths[key] = files.map(value => file(value, "injects." + key));
  }
  let defaults = {};
  if (manifest.defaults !== undefined) {
    defaults = JSON.parse(fs.readFileSync(file(manifest.defaults, "defaults"), "utf8"));
    if (!defaults || typeof defaults !== "object" || Array.isArray(defaults)) {
      throw new Error("插件默认配置必须是 JSON 对象");
    }
  }
  let assets = null;
  if (manifest.assets !== undefined) {
    assets = resolveSafePluginSubpath(pluginPath, manifest.assets);
    if (!assets || !fs.existsSync(assets) || !fs.statSync(assets).isDirectory()) {
      throw new Error("插件 assets 目录不存在或路径非法");
    }
  }
  return { defaults, assets, injects: paths };
}

function buildPluginEntry(pluginPath, manifest, source) {
  const entry = {
    manifest,
    manifestError: null,
    source,
    overridesBuiltin: false,
    installSource: source === "user" ? readPluginSourceMeta(pluginPath) : null,
    path: {
      plugin: pluginPath,
      data: path.join(BiliLoader.path.data, manifest.id),
    },
  };
  try {
    const files = readPluginFiles(pluginPath, manifest);
    entry.defaults = files.defaults;
    entry.path.injects = files.injects;
    entry.path.assets = files.assets;
  } catch (error) {
    entry.manifestError = error.message;
    if (typeof manifest.name !== "string") manifest.name = manifest.id;
  }
  return entry;
}

function pendingChanges() {
  const changes = new Map();
  if (!fs.existsSync(BiliLoader.path.plugins)) return changes;
  for (const entry of fs.readdirSync(BiliLoader.path.plugins, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(".pending-")) continue;
    const id = entry.name.slice(".pending-".length);
    if (!isValidPluginId(id)) continue;
    const dir = path.join(BiliLoader.path.plugins, entry.name);
    const install = resolveSafePluginSubpath(dir, "package");
    const removal = safeFile(resolveSafePluginSubpath(dir, "remove.json"));
    if (install && fs.existsSync(install) && getPluginManifest(install)?.id === id) {
      changes.set(id, { dir, install });
    } else if (removal) {
      changes.set(id, { dir, removal });
    }
  }
  return changes;
}

// 扫描所有已安装插件（profile 用户插件优先于内置插件）
function scanAllPlugins(includePending = true) {
  const pending = includePending ? pendingChanges() : new Map();
  // 启动时未能应用的变更留待重试，管理页和更新检查以实际安装目录为准。
  for (const id of Object.keys(BiliLoader.pendingErrors)) pending.delete(id);
  const plugins = Object.create(null);
  const builtinIds = new Set();

  const sources = [
    { dir: BiliLoader.path.builtinPlugins, source: "builtin" },
    { dir: BiliLoader.path.plugins, source: "user" },
  ];

  for (const { dir, source } of sources) {
    if (!dir) continue;
    const paths = getPluginPaths(dir);
    if (source === "user") {
      for (const change of pending.values()) {
        if (change.install) paths.push(change.install);
      }
    }
    for (const pluginPath of paths) {
      const manifest = getPluginManifest(pluginPath);
      if (!manifest || !isValidPluginId(manifest.id)) continue;

      if (source === "builtin") {
        builtinIds.add(manifest.id);
        plugins[manifest.id] = buildPluginEntry(pluginPath, manifest, "builtin");
      } else {
        const change = pending.get(manifest.id);
        if (change && pluginPath !== change.install) continue;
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

// 顺序单独保存，数字形式的插件 ID 在对象中会被重新排序。
function resolveDependencies(plugins, disabled) {
  const order = [];
  const errors = new Map();
  const visiting = new Set();
  const visited = new Set();

  function visit(id) {
    const plugin = plugins[id];
    if (!plugin || disabled.has(id)) return false;
    if (visited.has(id)) return !errors.has(id);
    if (visiting.has(id)) {
      const chain = [...visiting];
      const cycle = chain.slice(chain.indexOf(id));
      const message = "循环依赖：" + [...cycle, id].join(" → ");
      for (const member of cycle) errors.set(member, message);
      return false;
    }
    visiting.add(id);
    if (plugin.manifestError) {
      errors.set(id, plugin.manifestError);
    } else {
      const missing = (plugin.manifest.dependencies || []).filter(dep => !visit(dep));
      if (missing.length && !errors.has(id)) errors.set(id, "依赖不可用：" + missing.join("、"));
    }
    visiting.delete(id);
    visited.add(id);
    if (errors.has(id)) return false;
    order.push(id);
    return true;
  }

  for (const id of Object.keys(plugins)) visit(id);
  return { order, errors };
}

const earlyScripts = [];
const pageScriptEntries = [];

function canInjectWebScripts(id) {
  const plugin = BiliLoader.plugins[id];
  return !BiliLoader.pluginErrors[id]
    && plugin.manifest.frames !== "main"
    && plugin.path.injects.pageScripts.length > 0;
}

ipcMain.on("BiliLoader.documentStart", event => {
  if (!isTrustedMainFrame(event)) {
    event.returnValue = [];
    return;
  }
  event.returnValue = earlyScripts.filter(script => !BiliLoader.pluginErrors[script.id]).map(script => ({
    ...script, config: BiliLoader.api.readConfig(script.id),
  }));
});

ipcMain.on("BiliLoader.getPageScripts", event => {
  const client = isTrustedMainFrame(event);
  if (!client && !isBilibiliWebUrl(event.senderFrame?.url)) {
    event.returnValue = [];
    return;
  }
  event.returnValue = pageScriptEntries.filter(({ id }) =>
    client ? !BiliLoader.pluginErrors[id] : canInjectWebScripts(id)
  ).map(script => ({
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
  const scanned = scanAllPlugins(false);
  const { order, errors } = resolveDependencies(scanned, disabledSet);
  for (const [id, error] of errors) log("跳过异常插件:", id, error);

  for (const id of order) {
    const plugin = scanned[id];
    try {
      const failed = plugin.manifest.dependencies?.find(dep => !BiliLoader.plugins[dep]);
      if (failed) throw new Error("依赖加载失败：" + failed);
      const scripts = plugin.path.injects;
      const first = scripts.documentStart.map(file => fs.readFileSync(file, "utf8"));
      const page = scripts.pageScripts.map(file => fs.readFileSync(file, "utf8"));
      if (first.length) earlyScripts.push({ id, sources: first });
      if (page.length) pageScriptEntries.push({ id, sources: page });
      BiliLoader.plugins[id] = plugin;
      BiliLoader.pluginOrder.push(id);
    } catch (error) {
      log("插件加载失败:", id, error.message);
      BiliLoader.pluginErrors[id] = error.message;
    }
  }
  log(`插件加载完成，共 ${BiliLoader.pluginOrder.length} 个插件`);
}

module.exports = {
  SOURCE_META_FILE,
  isValidPluginId,
  readPluginFiles,
  canInjectWebScripts,
  resolveDependencies,
  pendingChanges,
  resolveSafePluginSubpath,
  getPluginManifest,
  scanAllPlugins,
  loadPluginsIfEnabled,
};
