const BiliLoader = require("./runtime.js");
const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const log = require("./clientLog.js");
const defaults = require("./defaults.json");

const electron = require("electron");
const { isTrustedAppUrl, isClientIndex, isBilibiliWebUrl } = require("./security.js");

const listeners = new Map();

function broadcastConfig(pluginId, config, changedKeys) {
  if (!electron.app.isReady()) return;
  if (pluginId && BiliLoader.pluginErrors[pluginId]) return;
  const sendToWeb = pluginId && BiliLoader.canInjectWebScripts(pluginId);
  for (const wc of electron.webContents.getAllWebContents()) {
    if (wc.isDestroyed()) continue;
    try {
      const main = wc.mainFrame;
      const url = main?.url || wc.getURL();
      if ((pluginId ? isTrustedAppUrl(url) : isClientIndex(url)) || (sendToWeb && isBilibiliWebUrl(url))) {
        wc.send("BiliLoader.configChanged", pluginId, config, changedKeys);
      }
      if (!sendToWeb) continue;
      for (const frame of main?.framesInSubtree || []) {
        if (frame !== main && isBilibiliWebUrl(frame.url)) {
          frame.send("BiliLoader.configChanged", pluginId, config, changedKeys);
        }
      }
    } catch (error) {
      // 窗口可能在配置落盘后退出，其他窗口仍需收到通知。
      log.warn("[BiliLoader] 发送配置变更失败", error);
    }
  }
}

function onConfigChange(pluginId, listener) {
  if (!listeners.has(pluginId)) listeners.set(pluginId, new Set());
  const group = listeners.get(pluginId);
  group.add(listener);
  return () => {
    group.delete(listener);
    if (!group.size) listeners.delete(pluginId);
  };
}

function getDefaultUpdateChannel() {
  const version = BiliLoader.versions.bili_loader;
  return version.includes("-") ? "beta" : "stable";
}

function getGlobalDefaults() {
  return {
    ...defaults,
    updateChannel: defaults.updateChannel || getDefaultUpdateChannel(),
  };
}

function ensureDirectories(paths) {
  for (const dir of paths) {
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
        log.info(`[BiliLoader] 创建目录: ${dir}`);
      }
    } catch (e) {
      log.error(`[BiliLoader] 创建目录失败: ${dir}`, e);
    }
  }
}

function getConfigPath(pluginId) {
  if (pluginId === "") {
    return BiliLoader.path.config;
  }
  if (typeof pluginId !== "string" || !Object.hasOwn(BiliLoader.plugins, pluginId)) {
    throw new Error("未知的插件配置");
  }
  const plugin = BiliLoader.plugins[pluginId];
  ensureDirectories([plugin.path.data]);
  return path.join(plugin.path.data, "config.json");
}

function readStoredConfig(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("配置必须是 JSON 对象");
    }
    return value;
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

function effectiveConfig(pluginId, stored) {
  if (pluginId) return { ...BiliLoader.plugins[pluginId].defaults, ...stored };
  const config = { ...getGlobalDefaults(), ...stored };
  for (const key of ["enabled", "blockAppUpdate", "enableMcpServer"]) {
    if (typeof config[key] !== "boolean") throw new Error(`${key} 必须是布尔值`);
  }
  // 主进程调试服务使用 CDP 端口的下一个端口。
  if (!Number.isInteger(config.mcpDebugPort) || config.mcpDebugPort < 1 || config.mcpDebugPort > 65534) {
    throw new Error("mcpDebugPort 必须是 1 至 65534 的整数");
  }
  if (!Array.isArray(config.disabledPlugins) || config.disabledPlugins.some(id => typeof id !== "string")) {
    throw new Error("disabledPlugins 必须是插件 ID 数组");
  }
  return config;
}

function readConfig(pluginId = "", strict = false) {
  const file = getConfigPath(pluginId);
  try {
    return effectiveConfig(pluginId, readStoredConfig(file));
  } catch (error) {
    if (strict) throw error;
    log.error(`[BiliLoader] 读取配置失败: ${file}`, error);
    // 文件缺失已在 readStoredConfig 中处理。读取失败时无法确定用户禁用了哪些插件。
    if (!pluginId) return { ...getGlobalDefaults(), enabled: false };
    return effectiveConfig(pluginId, {});
  }
}

// 在主进程一次同步完成读取、合并与替换，避免窗口用旧快照覆盖其他字段。
function patchConfig(pluginId, changes) {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
    throw new Error("无效的配置变更");
  }
  const file = getConfigPath(pluginId);
  const stored = readStoredConfig(file);
  const previous = effectiveConfig(pluginId, stored);
  const config = { ...stored, ...changes };
  const saved = effectiveConfig(pluginId, config);
  const changedKeys = Object.keys(changes).filter(key =>
    JSON.stringify(previous[key]) !== JSON.stringify(saved[key]));
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temp, JSON.stringify(config, null, 4), { flag: "wx" });
    fs.renameSync(temp, file);
  } catch (error) {
    if (error.code !== "EEXIST") fs.rmSync(temp, { force: true });
    throw error;
  }
  if (!changedKeys.length) return saved;
  broadcastConfig(pluginId, saved, changedKeys);
  for (const key of changedKeys) {
    for (const listener of listeners.get(pluginId) || []) {
      try { listener(key, saved[key]); } catch (error) {
        log.error("[BiliLoader] 插件配置监听失败", error);
      }
    }
  }
  return saved;
}

module.exports = { onConfigChange, ensureDirectories, readConfig, patchConfig };
