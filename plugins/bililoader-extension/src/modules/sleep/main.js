exports.onBiliAppReady = (app, { config }) => {
  const timeout = config.get("fall-asleep-time");
  if (timeout === undefined) return;
  if (!Number.isInteger(timeout) || timeout < 0 || timeout > 0x7fffffff) {
    throw new Error(`无效的客户端自动休眠时间: ${timeout}`);
  }

  // 客户端优先读取 customConfig，负数禁用休眠，0 会立即触发。
  app.configService.customConfig.fallAsleepTime = timeout === 0 ? -1 : timeout;
};
