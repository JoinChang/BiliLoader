const path = require("path");
const pkg = require("../../package.json");
const { getProfilePath } = require("./paths.js");

// 路径
const CORE_DIR = path.resolve(__dirname, "../..");
const BILILOADER_ROOT = path.resolve(CORE_DIR, "../..");
const BILILOADER_PROFILE = getProfilePath();

const runtime = {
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
  plugins: Object.create(null),
  pluginOrder: [],
  pluginErrors: Object.create(null),
  pendingErrors: Object.create(null),
  canInjectWebScripts(id) {
    const plugin = runtime.plugins[id];
    return !runtime.pluginErrors[id]
      && plugin.manifest.frames !== "main"
      && plugin.path.injects.pageScripts.length > 0;
  },
};

module.exports = runtime;
