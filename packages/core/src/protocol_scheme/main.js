const { app, protocol, net } = require("electron");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { linuxPort } = require("../init/paths.js");
const { isPathWithin } = require("../init/security.js");

app.on("ready", () => {
  const schemes = ["local"];
  const old_schemes = app.commandLine.getSwitchValue("fetch-schemes");
  const new_schemes = [old_schemes, ...schemes].join(",");
  app.commandLine.appendSwitch("fetch-schemes", new_schemes);
});

protocol.registerSchemesAsPrivileged([
  {
    scheme: "local",
    privileges: {
      standard: false,
      secure: linuxPort,
      allowServiceWorkers: true,
      corsEnabled: linuxPort,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true
    }
  }
]);

/**
 * 校验解析后的路径及其真实路径是否在基目录内，防止路径穿越与符号链接逃逸
 */
function safePath(baseDir, filePath) {
  if (typeof baseDir !== "string" || typeof filePath !== "string") return null;
  if (filePath.includes("\0")) return null;
  const resolved = path.resolve(baseDir, filePath);
  if (!isPathWithin(resolved, baseDir)) {
    return null;
  }
  try {
    const realBase = fs.realpathSync(baseDir);
    const realTarget = fs.realpathSync(resolved);
    if (!isPathWithin(realTarget, realBase)) {
      return null;
    }
    return realTarget;
  } catch {
    return null;
  }
}

function decodeRawPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname.slice(1));
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  return decoded;
}

function getAllowedPluginDirs() {
  const dirs = [];
  if (BiliLoader.path?.root) dirs.push(BiliLoader.path.root);
  const loadedPlugins = BiliLoader.plugins || {};
  for (const id of Object.keys(loadedPlugins)) {
    const pluginDir = loadedPlugins[id]?.path?.plugin;
    if (pluginDir) dirs.push(pluginDir);
  }
  return dirs;
}

function resolveWithinDirs(targetPath, allowedDirs) {
  if (!targetPath || targetPath.includes("\0")) return null;
  const resolved = path.resolve(targetPath);
  for (const dir of allowedDirs) {
    if (!isPathWithin(resolved, dir)) continue;
    try {
      const realBase = fs.realpathSync(dir);
      const realTarget = fs.realpathSync(resolved);
      if (isPathWithin(realTarget, realBase)) {
        return realTarget;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function resolveFile(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "local:") return null;

  const rawPath = decodeRawPath(parsed.pathname);
  if (rawPath === null) return null;

  switch (parsed.host) {
    case "root":
      return safePath(BiliLoader.path.root, path.normalize(rawPath));
    case "plugin": {
      const normalized = path.normalize(rawPath);
      const [pluginId, ...parts] = normalized.split(path.sep);
      if (!pluginId || !Object.hasOwn(BiliLoader.plugins || {}, pluginId)) return null;
      const assets = BiliLoader.plugins[pluginId]?.path?.assets;
      return assets ? safePath(assets, parts.join(path.sep)) : null;
    }
    case "":
      // 空 host 仅用于已加载的核心或启用插件的脚本模块路径，不允许访问配置或 userData 目录。
      return resolveWithinDirs(rawPath, getAllowedPluginDirs());
    default:
      return null;
  }
}

exports.resolveFile = resolveFile;

exports.protocolRegister = (protocol) => {
  if (protocol.isProtocolIntercepted("local")) return;
  if (linuxPort) {
    protocol.handle("local", async req => {
      const file = resolveFile(req.url);
      if (!file) return new Response(null, { status: 404 });
      const response = await net.fetch(pathToFileURL(file).href);
      const headers = new Headers(response.headers);
      headers.set("Access-Control-Allow-Origin", "https://bilipc.bilibili.com");
      return new Response(response.body, { headers, status: response.status });
    });
    return;
  }
  protocol.interceptFileProtocol("local", (req, callback) => {
    const file = resolveFile(req.url);
    callback(file ? { path: file } : { error: -6 });
  });
};
