export const UPDATE_CHANNELS = Object.freeze({
  STABLE: "stable",
  BETA: "beta",
});

export function getDefaultUpdateChannel(version = BiliLoader?.versions?.bili_loader) {
  const cleaned = String(version || "").trim().split("+", 1)[0];
  return cleaned.includes("-")
    ? UPDATE_CHANNELS.BETA
    : UPDATE_CHANNELS.STABLE;
}

export function normalizeUpdateChannel(channel, version = BiliLoader?.versions?.bili_loader) {
  if (channel === UPDATE_CHANNELS.STABLE || channel === UPDATE_CHANNELS.BETA) {
    return channel;
  }
  return getDefaultUpdateChannel(version);
}

export async function checkUpdate({ channel } = {}) {
  if (typeof BiliLoader?.api?.checkBiliLoaderUpdate !== "function") {
    throw new Error("更新检查接口尚未加载，请重启客户端后再试");
  }
  const resolvedChannel = normalizeUpdateChannel(channel);
  return BiliLoader.api.checkBiliLoaderUpdate({ channel: resolvedChannel });
}
