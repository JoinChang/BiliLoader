const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { inject } = require("./inject.js");

module.exports = function installMac(source) {
  const applications = path.join(os.homedir(), "Applications");
  const target = path.join(applications, "哔哩哔哩 (BiliLoader).app");
  fs.mkdirSync(applications, { recursive: true });
  const replacing = fs.existsSync(target);
  if (replacing && (fs.realpathSync(source) === fs.realpathSync(target)
    || !fs.existsSync(path.join(target, "Contents/Resources/.bililoader")))) {
    throw new Error(`请指定原版客户端，并确认目标位置可用：${target}`);
  }

  // 在同一卷完成复制、注入和签名，校验通过后再替换上一次安装的副本。
  const temp = fs.mkdtempSync(path.join(applications, ".bililoader-"));
  const copy = path.join(temp, "BiliLoader.app");
  const previous = path.join(temp, "previous.app");
  try {
    execFileSync("/usr/bin/ditto", [source, copy]);
    const resources = path.join(copy, "Contents/Resources");
    const { version, headerHash } = inject(resources);
    fs.writeFileSync(path.join(resources, ".bililoader"), version);
    const plist = path.join(copy, "Contents/Info.plist");
    execFileSync("/usr/libexec/PlistBuddy", ["-c",
      `Set :ElectronAsarIntegrity:Resources/app.asar:hash ${headerHash}`, plist]);
    execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", "--preserve-metadata=entitlements", copy]);
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", copy]);
    if (replacing) fs.renameSync(target, previous);
    try {
      fs.renameSync(copy, target);
    } catch (error) {
      if (replacing) fs.renameSync(previous, target);
      throw error;
    }
    console.log(`客户端基础版本 ${version}。请完全退出原版客户端，打开 ${target}`);
  } finally {
    if (fs.existsSync(target) || !fs.existsSync(previous)) {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
};
