const fs = require("fs");
const path = require("path");
const log = require("./clientLog.js");
const defaults = require("./defaults.json");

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

function readConfig(pluginId) {
  const configPath = getConfigPath(pluginId);
  if (!configPath) return {};
  try {
    const data = fs.readFileSync(configPath, "utf-8");
    const parsed = JSON.parse(data);
    if (configPath === BiliLoader.path.config) {
      return { ...getGlobalDefaults(), ...parsed };
    }
    return parsed;
  } catch (e) {
    if (configPath === BiliLoader.path.config) {
      return getGlobalDefaults();
    }
    return {};
  }
}

function writeConfig(pluginId, config) {
  const configPath = getConfigPath(pluginId);
  if (!configPath) return false;
  try {
    const serialized = JSON.stringify(config, null, 4);
    if (typeof serialized !== "string") return false;
    fs.writeFileSync(configPath, serialized);
    return true;
  } catch (e) {
    log.error(`[BiliLoader] 配置保存失败: ${e}`);
    return false;
  }
}

module.exports = { ensureDirectories, readConfig, writeConfig };
