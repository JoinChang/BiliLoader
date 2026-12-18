// 运行在 Electron 主进程下的插件入口
const stealth = require("./modules/stealth/main.js");
const customCdn = require("./modules/custom-cdn/main.js");
const webRequestRouter = require("./modules/web_request_router/main.js");

exports.onBiliAppReady = (app, { readConfig }) => {
  const timeout = readConfig()["fall-asleep-time"];
  if (timeout === undefined) return;
  if (!Number.isInteger(timeout) || timeout < 0 || timeout > 0x7fffffff) {
    throw new Error(`无效的客户端自动休眠时间: ${timeout}`);
  }

  // 客户端优先读取 customConfig，负数禁用休眠，0 会立即触发。
  app.configService.customConfig.fallAsleepTime = timeout === 0 ? -1 : timeout;
};

exports.onBrowserWindowCreated = (window, { readConfig }) => {
  // 直播间隐身
  stealth.register(window, () => !!readConfig()["stealth-live"]);

  // 自定义 CDN 线路
  customCdn.register(readConfig);

  // webRequest 拦截
  webRequestRouter.register(window.webContents.session);
};
