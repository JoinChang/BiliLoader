#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { inject, CORE_DIR } = require("./inject.js");
const { getProfilePath } = require("../packages/core/src/init/paths.js");
const defaults = require("../packages/core/src/init/defaults.json");

function findAppDir() {
  const index = process.argv.indexOf("--app");
  if (index !== -1) {
    const target = process.argv[index + 1];
    if (!target) throw new Error("请在 --app 后指定客户端安装目录");
    return path.resolve(target);
  }
  if (process.platform === "win32") {
    const powershell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
    return execFileSync(powershell, [
      "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "setup.ps1"), "-Locate",
    ], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "inherit"] }).trim();
  }
  return execFileSync("/bin/sh", [path.join(__dirname, "../setup.sh"), "--locate"], {
    encoding: "utf8",
  }).trim();
}

function prepareProfile() {
  const profile = getProfilePath();
  for (const dir of ["data", "plugins"]) {
    fs.mkdirSync(path.join(profile, dir), { recursive: true });
  }
  const config = path.join(profile, "config.json");
  try {
    fs.writeFileSync(config, JSON.stringify(defaults, null, 4), { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}

function main() {
  const dir = findAppDir();
  if (!dir) throw new Error("请用 --app 指定哔哩哔哩安装目录");
  const linuxPort = process.platform === "linux" && fs.existsSync(path.join(dir, "app/app.asar"));
  const resources = path.join(dir, process.platform === "darwin" ? "Contents/Resources" : "resources");
  if (!linuxPort && !fs.existsSync(path.join(resources, "app.asar"))) {
    throw new Error("找不到客户端 app.asar，请用 --app 指定哔哩哔哩安装目录");
  }
  console.log("客户端目录  " + dir);
  console.log("BiliLoader  " + CORE_DIR);
  prepareProfile();
  if (linuxPort) return require("./install-linux.js")(dir);
  if (process.platform === "darwin") return require("./install-mac.js")(dir);
  const { version } = inject(resources);
  console.log("BiliLoader 已就绪，客户端基础版本 " + version + "。启动或完全重启哔哩哔哩即可生效。");
}

try {
  main();
} catch (error) {
  console.error("安装失败：" + error.message);
  if (["EPERM", "EBUSY", "EACCES"].includes(error.code)) {
    console.error("请完全退出哔哩哔哩，并确认当前账户有目录写入权限。");
  }
  process.exitCode = 1;
}
