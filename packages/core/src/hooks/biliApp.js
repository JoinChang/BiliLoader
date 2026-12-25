const { readConfig } = require("../init/config.js");
const log = require("../init/clientLog.js");
const { installUpdateHook } = require("./clientUpdate.js");

function blockAutoUpdate({ configService, updateService }) {
  // 增量包由客户端独立检查，不经过 electron-updater。
  configService.customConfig.ignorePatchUpdate = true;
  const checkForUpdate = updateService.checkForUpdate;
  if (typeof checkForUpdate !== "function") {
    throw new Error("找不到客户端更新检查方法");
  }

  updateService.checkForUpdate = function (autocheck, ...args) {
    if (!autocheck) return checkForUpdate.call(this, autocheck, ...args);

    // 客户端依赖首次检查完成信号，缺少结果时会一直阻止休眠。
    if (configService.autoUpdateInfo == null) {
      configService.autoUpdateInfo = {};
      configService.autoUpdateInfoReady$.next();
    }
  };
}

exports.observeBiliApp = (onReady) => {
  const { blockAppUpdate = true } = readConfig();
  function initialize(app) {
    if (process.platform === "win32") {
      try {
        installUpdateHook();
      } catch (error) {
        log.error("[BiliLoader] 注册客户端更新后自动注入失败", error);
      }
    }
    if (blockAppUpdate) {
      try {
        blockAutoUpdate(app);
      } catch (error) {
        log.error("[BiliLoader] 禁用客户端自动更新失败", error);
      }
    }
    onReady(app);
  }

  if (globalThis.biliApp) return initialize(globalThis.biliApp);

  // 启动窗口早于主进程服务，后续窗口又晚于首次更新检查。在客户端发布服务时执行一次。
  Object.defineProperty(globalThis, "biliApp", {
    configurable: true,
    set(app) {
      if (!app) return;
      Object.defineProperty(globalThis, "biliApp", {
        value: app, writable: true, enumerable: true, configurable: true,
      });
      initialize(app);
    },
  });
};
