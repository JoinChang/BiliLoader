const BiliLoader = require("../init/runtime.js");
const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");
const { app } = require("electron");
const { log } = require("../logger.js");
const { linuxPort } = require("../init/paths.js");

// 客户端按 .version 的原始内容命名增量包。修订版的标记可能与 package.json 不同。
function archiveName(version) {
  return createHash("md5").update(version).digest("hex").slice(0, 16) + ".asar";
}

function previousVersion(dir, pending, last) {
  const staged = archiveName(pending);
  const archives = fs.readdirSync(dir).filter(name => /^[a-f0-9]{16}\.asar$/.test(name));
  if (!archives.includes(staged)) return;
  if (last && archives.includes(archiveName(last))) return last;

  // 首次启用时，客户端上次启动已清理旧包，只接受唯一且版本、文件名匹配的原包。
  if (archives.length !== 2) return;
  const other = archives.find(name => name !== staged);
  const { version } = JSON.parse(fs.readFileSync(path.join(dir, other, "package.json"), "utf8"));
  if (typeof version === "string" && archiveName(version) === other) return version;
}

function pendingUpdate(root, marker, last) {
  if (!fs.existsSync(marker)) return;
  const pending = fs.readFileSync(marker, "utf8");
  if (pending === last) return;
  const dir = path.dirname(marker);
  const semver = require(path.join(root, "node_modules", "semver"));
  if (!semver.valid(pending)) return;
  const previous = previousVersion(dir, pending, last);
  const installed = require(path.join(app.getAppPath(), "package.json")).version;
  if (!semver.valid(previous) || semver.gte(previous, pending)
    || semver.lt(previous, installed)) return;

  const clientFs = require(path.join(root, "node_modules", "fs-extra"));
  return { previous, pending, clientFs, staged: path.join(dir, archiveName(pending)) };
}

// 原生入口同步读取版本并清理其它包。只在此期间覆盖这两个路径，保留磁盘上的更新。
function startPrevious(entry, marker, { previous, pending, clientFs, staged }) {
  const { readFileSync, removeSync } = clientFs;
  clientFs.readFileSync = function (file, ...args) {
    const value = readFileSync.call(this, file, ...args);
    return file === marker && value === pending ? previous : value;
  };
  clientFs.removeSync = function (file, ...args) {
    if (typeof file === "string" && path.normalize(file) === staged) return;
    return removeSync.call(this, file, ...args);
  };
  try {
    log(`保留客户端版本 ${previous}，暂缓应用增量包 ${pending}`);
    require(entry);
  } finally {
    clientFs.readFileSync = readFileSync;
    clientFs.removeSync = removeSync;
  }
}

exports.startClient = (blockAppUpdate = true) => {
  if (linuxPort) {
    // 独立 Electron 启动的移植版保留原始入口，自行处理版本更新。
    require(app.getAppPath());
    return;
  }
  const root = path.join(process.resourcesPath, "app.asar");
  const entry = path.join(root, "_index.js");
  const dir = path.join(app.getPath("userData"), "resource");
  const marker = path.join(dir, ".version");
  const record = path.join(BiliLoader.path.profile, "client-version");
  let last, update;
  try {
    if (fs.existsSync(record)) last = fs.readFileSync(record, "utf8");
    if (blockAppUpdate) update = pendingUpdate(root, marker, last);
  } catch (error) {
    log("读取客户端增量版本失败", error.message);
  }

  if (update) startPrevious(entry, marker, update);
  else require(entry);

  // 只记录实际加载的包，避免把待应用的修订号误存为当前版本。
  try {
    const version = update?.previous ?? fs.readFileSync(marker, "utf8");
    const main = path.join(dir, archiveName(version), "main", "index.js");
    if (version !== last && require.cache[main]) fs.writeFileSync(record, version);
  } catch (error) {
    log("记录客户端运行版本失败", error.message);
  }
};
