const electron = require("electron");
const log = require("./clientLog.js");
const path = require("path");
const pkg = require("../../package.json");

const { ensureDirectories, readConfig, writeConfig, patchConfig } = require("./config.js");
// 从 beta.2 升级时，旧入口在覆盖文件前已经缓存了缺少完整性校验的更新器。
const updaterPath = require.resolve("./updater.js");
if (require.cache[updaterPath] && !require.cache[updaterPath].exports.verifyPendingManifest) {
  delete require.cache[updaterPath];
}
const { checkBiliLoaderUpdate, updateBiliLoader } = require("./updater.js");
const { getProfilePath } = require("./paths.js");
const {
  isTrustedAppUrl,
  isTrustedMainFrame,
  assertTrustedMainFrame,
  validateExternalUrl,
} = require("./security.js");
const {
  listPlugins,
  setPluginEnabled,
  installPluginFromRemote,
  installPluginFromLocal,
  uninstallPlugin,
  checkPluginUpdate,
  fetchPluginRegistry,
  openPluginFolder,
} = require("../plugin_loader/manager.js");

// 路径
const CORE_DIR = path.resolve(__dirname, "../..");
const BILILOADER_ROOT = path.resolve(CORE_DIR, "../..");
const BILILOADER_PROFILE = getProfilePath();
const clientRoot = electron.app.getAppPath();

// 通用缓存（带键长度、单条体积、总容量与条目数上限）
const MAX_CACHE_ENTRIES = 256;
const MAX_CACHE_KEY_LENGTH = 256;
const MAX_CACHE_VALUE_BYTES = 1024 * 1024;
const MAX_CACHE_TOTAL_BYTES = 16 * 1024 * 1024;
const _cache = new Map();
let _cacheBytes = 0;

function setCache(key, value) {
  if (typeof key !== "string" || key.length === 0 || key.length > MAX_CACHE_KEY_LENGTH) {
    throw new Error("无效的缓存键");
  }
  const existing = _cache.get(key);
  if (value === undefined) {
    if (existing) {
      _cacheBytes -= existing.size;
      _cache.delete(key);
    }
    return true;
  }
  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new Error("缓存值无法序列化");
  }
  if (typeof serialized !== "string") {
    throw new Error("缓存值无法序列化");
  }
  const size = Buffer.byteLength(serialized, "utf8");
  if (size > MAX_CACHE_VALUE_BYTES) {
    throw new Error(`缓存值超过大小上限（最大 ${Math.round(MAX_CACHE_VALUE_BYTES / 1024)}KB）`);
  }
  if (existing) {
    _cacheBytes -= existing.size;
    _cache.delete(key);
  }
  while (_cache.size >= MAX_CACHE_ENTRIES || _cacheBytes + size > MAX_CACHE_TOTAL_BYTES) {
    const oldestKey = _cache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = _cache.get(oldestKey);
    _cacheBytes -= oldest.size;
    _cache.delete(oldestKey);
  }
  _cache.set(key, { value, size });
  _cacheBytes += size;
  return true;
}

function getCache(key) {
  if (typeof key !== "string" || key.length === 0 || key.length > MAX_CACHE_KEY_LENGTH) {
    return undefined;
  }
  return _cache.get(key)?.value;
}

function emitUpdateProgress(progress) {
  for (const wc of electron.webContents.getAllWebContents()) {
    if (!wc.isDestroyed() && isTrustedAppUrl(wc.mainFrame?.url || wc.getURL())) {
      wc.send("BiliLoader.updateProgress", progress);
    }
  }
}

// BiliLoader 对象
const BiliLoader = {
  path: {
    root: CORE_DIR,
    home: BILILOADER_ROOT,
    profile: BILILOADER_PROFILE,
    data: path.join(BILILOADER_PROFILE, "data"),
    plugins: path.join(BILILOADER_PROFILE, "plugins"),
    builtinPlugins: path.join(BILILOADER_ROOT, "plugins"),
    config: path.join(BILILOADER_PROFILE, "config.json"),
  },
  versions: {
    bili_loader: pkg.version,
    node: process.versions.node,
    chrome: process.versions.chrome,
    electron: process.versions.electron,
  },
  package: {
    get bilibili() { return require(path.join(clientRoot, "package.json")); },
    bili_loader: pkg,
  },
  api: {
    readConfig,
    writeConfig,
    patchConfig,
    openExternal: (url) => electron.shell.openExternal(validateExternalUrl(url)),
    openProfileFolder: async () => {
      ensureDirectories([BiliLoader.path.profile]);
      const errMsg = await electron.shell.openPath(BiliLoader.path.profile);
      if (errMsg) throw new Error(`打开配置目录失败: ${errMsg}`);
      return true;
    },
    relaunch: () => { electron.app.relaunch(); electron.app.quit(); },
    checkBiliLoaderUpdate,
    updateBiliLoader: (zipUrl) => updateBiliLoader(zipUrl, emitUpdateProgress),
    listPlugins,
    setPluginEnabled,
    installPluginFromRemote,
    installPluginFromLocal,
    uninstallPlugin,
    checkPluginUpdate,
    fetchPluginRegistry,
    openPluginFolder,
    setCache,
    getCache,
  },
  plugins: Object.create(null),
  pluginOrder: [],
  pluginErrors: Object.create(null),
  pendingErrors: Object.create(null),
};

// 初始化
ensureDirectories([
  BiliLoader.path.profile,
  BiliLoader.path.data,
  BiliLoader.path.plugins,
]);

globalThis.BiliLoader = BiliLoader;

// 插件和框架管理操作仅供客户端主界面使用。
const managementMethods = new Set([
  "openProfileFolder", "checkBiliLoaderUpdate", "updateBiliLoader",
  "listPlugins", "setPluginEnabled", "installPluginFromRemote",
  "installPluginFromLocal", "uninstallPlugin", "checkPluginUpdate",
  "fetchPluginRegistry", "openPluginFolder",
]);

function isClientIndex(event) {
  return new URL(event.senderFrame.url).pathname.endsWith("/index.html");
}

// IPC 注册
const { ipcMain } = require("electron");

ipcMain.on("BiliLoader.BiliLoader.BiliLoader", (event) => {
  if (!isTrustedMainFrame(event)) {
    event.returnValue = null;
    return;
  }
  const { api, ...safeObj } = BiliLoader;
  event.returnValue = { ...safeObj, hiddenMethods: isClientIndex(event) ? [] : [...managementMethods] };
});

ipcMain.on("BiliLoader.readPluginConfig", (event, pluginId) => {
  if (!isTrustedMainFrame(event) || typeof pluginId !== "string" || !Object.hasOwn(BiliLoader.plugins, pluginId)) {
    event.returnValue = {};
    return;
  }
  event.returnValue = readConfig(pluginId);
});

// API 方法白名单
const API_WHITELIST = new Set([
  "readConfig", "writeConfig", "patchConfig", "openExternal", "relaunch", "setCache", "getCache",
  ...managementMethods,
]);

ipcMain.handle("BiliLoader.BiliLoader.api", async (event, method, args) => {
  assertTrustedMainFrame(event, method);
  if (!API_WHITELIST.has(method) || (managementMethods.has(method) && !isClientIndex(event))) {
    throw new Error(`不允许的 API 方法: ${method}`);
  }
  const callArgs = args === undefined ? [] : args;
  if (!Array.isArray(callArgs)) {
    throw new Error("无效的 API 参数列表");
  }
  if (method === "writeConfig" || method === "patchConfig") {
    const targetId = callArgs[0];
    const isFrameworkConfig = targetId === "" || targetId === null || targetId === undefined;
    const isRegisteredPlugin = typeof targetId === "string" && Object.hasOwn(BiliLoader.plugins, targetId);
    if (isFrameworkConfig && !isClientIndex(event)) throw new Error("仅客户端主界面可修改框架配置");
    if (!isFrameworkConfig && !isRegisteredPlugin) {
      throw new Error("不允许写入未注册插件的配置");
    }
  }
  try {
    if (method === "readConfig") return readConfig(callArgs[0], true);
    return await BiliLoader.api[method](...callArgs);
  } catch (error) {
    log.error(`[BiliLoader] API 执行失败: ${method}`, error);
    throw new Error(error.message || String(error));
  }
});
