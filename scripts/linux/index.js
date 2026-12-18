const path = require("path");
const { app } = require("electron");

// 移植版通过独立的 Electron 加载 app/app.asar，扩展目录与该包相邻。
const archive = path.resolve(path.dirname(process.execPath), "../app/app.asar");
app.setAppPath(archive);
app.setVersion(require(path.join(archive, "package.json")).version);
require("../../packages/core/src/entry.js");
