const BiliLoader = require("../init/runtime.js");
const fs = require("fs");
const path = require("path");
const { app } = require("electron");

// 由 electron-updater 完成下载、校验和退出决策。立即更新和下载后正常退出都会经过 doInstall。
function installAndRestore(options) {
  const { versionInfo, downloadedFileInfo, packageFile } = this.downloadedUpdateHelper;
  if (!versionInfo?.version || !downloadedFileInfo?.sha512) {
    throw new Error("无法识别客户端完整更新包");
  }
  const scripts = path.join(BiliLoader.path.home, "scripts");
  const inject = path.join(scripts, "inject.js");
  fs.accessSync(inject, fs.constants.R_OK);
  const helper = fs.readFileSync(path.join(scripts, "update-client.ps1"), "utf8");
  const powershell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const job = {
    client: process.execPath,
    installer: options.installerPath,
    packageFile,
    installDirectory: this.installDirectory,
    sha512: Buffer.from(downloadedFileInfo.sha512, "base64").toString("hex"),
    version: versionInfo.version,
    inject,
    relaunch: options.isForceRunAfter,
    userData: app.commandLine.getSwitchValue("user-data-dir"),
    log: path.join(BiliLoader.path.profile, "client-update.log"),
  };
  // 由 Electron 在主进程退出后接力。参数作为 JSON 数据传入，路径中的引号不参与脚本解析。
  const data = Buffer.from(JSON.stringify(job)).toString("base64");
  const command = `$job = '${data}'\n${helper}`;
  app.relaunch({
    execPath: powershell,
    args: ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", command],
  });
  return true;
}

exports.installUpdateHook = () => {
  // 实际运行的更新器可能来自增量包，不能直接加载安装目录下的另一个实例。
  const suffix = path.join("node_modules", "electron-updater", "out", "main.js");
  const loaded = Object.values(require.cache).find(mod => mod.filename.endsWith(suffix));
  const updater = loaded?.exports.autoUpdater;
  if (typeof updater?.doInstall !== "function") throw new Error("找不到客户端更新器");
  updater.doInstall = installAndRestore;
};
