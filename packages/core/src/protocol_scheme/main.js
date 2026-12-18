const { app, protocol, net } = require("electron");
const path = require("path");
const { pathToFileURL } = require("url");
const { linuxPort } = require("../init/paths.js");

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
 * 校验解析后的路径是否在基目录内，防止路径穿越
 */
function safePath(baseDir, filePath) {
  const resolved = path.resolve(baseDir, filePath);
  if (!resolved.startsWith(path.resolve(baseDir) + path.sep) && resolved !== path.resolve(baseDir)) {
    return null;
  }
  return resolved;
}

function resolveFile(url) {
  const { host, pathname } = new URL(url);
  const filepath = path.normalize(decodeURI(pathname.slice(1)));
  switch (host) {
    case "root":
      return safePath(BiliLoader.path.root, filepath);
    case "profile":
      return linuxPort ? null : safePath(BiliLoader.path.profile, filepath);
    case "plugin": {
      const [pluginId, ...parts] = filepath.split(path.sep);
      const assets = BiliLoader.plugins[pluginId]?.path?.assets;
      return assets && safePath(assets, parts.join(path.sep));
    }
    default:
      if (host) return linuxPort ? null : safePath(path.join(app.getPath("userData"), host), filepath);
      // 空 host 表示插件脚本的绝对路径。
      const resolved = path.resolve(filepath);
      const allowed = [BiliLoader.path.root, BiliLoader.path.plugins, BiliLoader.path.builtinPlugins];
      if (!linuxPort) allowed.push(BiliLoader.path.profile);
      return allowed.some(dir => resolved.startsWith(path.resolve(dir) + path.sep)) ? resolved : null;
  }
}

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
