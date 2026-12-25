// 运行在 Electron 主进程下的插件入口
const stealth = require("./modules/stealth/main.js");
const customCdn = require("./modules/custom-cdn/main.js");

exports.onActivate = (ctx) => {
  customCdn.register(ctx);
  stealth.registerRule(ctx);
};

exports.onBiliAppReady = (app, { readConfig }) => {
  const timeout = readConfig()["fall-asleep-time"];
  if (timeout === undefined) return;
  if (!Number.isInteger(timeout) || timeout < 0 || timeout > 0x7fffffff) {
    throw new Error(`无效的客户端自动休眠时间: ${timeout}`);
  }

  // 客户端优先读取 customConfig，负数禁用休眠，0 会立即触发。
  app.configService.customConfig.fallAsleepTime = timeout === 0 ? -1 : timeout;
};

exports.onBrowserWindowCreated = (window, { config, readConfig }) => {
  const enabled = () => !!readConfig()["stealth-live"];
  stealth.register(window, enabled);
  const unsubscribe = config.onChange(settings => {
    if (settings["stealth-live"]) stealth.register(window, enabled);
  });
  window.once("closed", unsubscribe);
};
