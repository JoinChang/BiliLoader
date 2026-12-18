const fs = require("fs");
const os = require("os");
const path = require("path");
const { readArchive } = require("./inject.js");

// desktop 文件先解析字符串转义，再按 Exec 规则解析参数和字段码。
function quoteArgument(value) {
  if (/[\r\n]/.test(value)) throw new Error("启动路径不能包含换行符");
  const quoted = value.replace(/["`$\\]/g, "\\$&").replace(/\\/g, "\\\\").replace(/%/g, "%%");
  return `"${quoted}"`;
}

module.exports = function installLinux(dir) {
  const runtime = path.join(dir, "electron/electron");
  fs.accessSync(runtime, fs.constants.X_OK);
  const { version, injected } = readArchive(path.join(dir, "app/app.asar"));
  if (injected) throw new Error("请指定原始 Linux 移植版目录，避免重复加载 BiliLoader");

  const home = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local/share");
  const apps = path.join(home, "applications");
  fs.mkdirSync(apps, { recursive: true });
  const launcher = path.join(apps, "bililoader.desktop");
  const args = [runtime, path.join(__dirname, "linux")].map(quoteArgument).join(" ");
  fs.writeFileSync(launcher, [
    "[Desktop Entry]",
    "Type=Application",
    "Name=哔哩哔哩 (BiliLoader)",
    `Exec=env ELECTRON_FORCE_IS_PACKAGED=true ${args}`,
    "Icon=bilibili",
    "Categories=AudioVideo;Video;",
    "",
  ].join("\n"));
  console.log(`客户端基础版本 ${version}。请完全退出原版客户端，从应用菜单启动「哔哩哔哩 (BiliLoader)」。`);
};
