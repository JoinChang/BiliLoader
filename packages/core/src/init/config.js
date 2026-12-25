const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const log = require("./clientLog.js");
const defaults = require("./defaults.json");

const electron = require("electron");
const { isTrustedAppUrl, isBilibiliWebUrl } = require("./security.js");
const { canInjectWebScripts } = require("../plugin_loader/manifest.js");

const listeners = new Map();

function broadcastConfig(pluginId, config) {
  if (!electron.app.isReady()) return;
  const sendToWeb = pluginId && canInjectWebScripts(pluginId);
  for (const wc of electron.webContents.getAllWebContents()) {
    if (wc.isDestroyed()) continue;
    try {
      const main = wc.mainFrame;
      const url = main?.url || wc.getURL();
      if (isTrustedAppUrl(url) || (sendToWeb && isBilibiliWebUrl(url))) {
        wc.send("BiliLoader.configChanged", pluginId, config);
      }
      if (!sendToWeb) continue;
      for (const frame of main?.framesInSubtree || []) {
        if (frame !== main && isBilibiliWebUrl(frame.url)) {
          frame.send("BiliLoader.configChanged", pluginId, config);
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
  const version = String(globalThis.BiliLoader?.versions?.bili_loader || "");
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
  if (pluginId === undefined || pluginId === null || pluginId === "") {
    return BiliLoader.path.config;
  }
  if (typeof pluginId !== "string" || !BiliLoader.plugins || !Object.hasOwn(BiliLoader.plugins, pluginId)) {
    return null;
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
  const base = pluginId ? BiliLoader.plugins[pluginId].defaults : getGlobalDefaults();
  return { ...base, ...stored };
}

function readConfig(pluginId, strict = false) {
  const file = getConfigPath(pluginId);
  if (!file) return {};
  try {
    return effectiveConfig(pluginId, readStoredConfig(file));
  } catch (error) {
    if (strict) throw error;
    log.error(`[BiliLoader] 读取配置失败: ${file}`, error);
    return effectiveConfig(pluginId, {});
  }
}

function writeConfig(pluginId, config) {
  const file = getConfigPath(pluginId);
  if (!file || !config || typeof config !== "object" || Array.isArray(config)) return false;
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temp, JSON.stringify(config, null, 4), { flag: "wx" });
    fs.renameSync(temp, file);
  } catch (error) {
    log.error("[BiliLoader] 配置保存失败", error);
    if (error.code !== "EEXIST") fs.rmSync(temp, { force: true });
    return false;
  }
  const saved = effectiveConfig(pluginId, config);
  broadcastConfig(pluginId || "", saved);
  if (pluginId) {
    for (const listener of listeners.get(pluginId) || []) {
      try { listener(saved); } catch (error) {
        log.error("[BiliLoader] 插件配置监听失败", error);
      }
    }
  }
  return true;
}

// 在主进程一次同步完成读取、合并与替换，避免窗口用旧快照覆盖其他字段。
function patchConfig(pluginId, changes) {
  const file = getConfigPath(pluginId);
  if (!file || !changes || typeof changes !== "object" || Array.isArray(changes)) {
    throw new Error("无效的配置变更");
  }
  const next = { ...readStoredConfig(file), ...changes };
  if (!writeConfig(pluginId, next)) throw new Error("保存配置失败");
  return effectiveConfig(pluginId, next);
}

module.exports = { onConfigChange, ensureDirectories, readConfig, writeConfig, patchConfig };
