const path = require("path");
const { linuxPort } = require("./paths.js");

// Linux 移植版在入口中初始化自己的日志，提前加载它的 electron-log 会触发启动错误 012。
module.exports = linuxPort
  ? console
  : require(path.join(process.resourcesPath, "app.asar", "node_modules", "electron-log"));
