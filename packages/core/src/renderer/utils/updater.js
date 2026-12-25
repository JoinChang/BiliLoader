export const UPDATE_CHANNELS = Object.freeze({
  STABLE: "stable",
  BETA: "beta",
});

export function getDefaultUpdateChannel(version) {
  const cleaned = String(version || "").trim().split("+", 1)[0];
  return cleaned.includes("-")
    ? UPDATE_CHANNELS.BETA
    : UPDATE_CHANNELS.STABLE;
}

export function normalizeUpdateChannel(channel, version) {
  if (channel === UPDATE_CHANNELS.STABLE || channel === UPDATE_CHANNELS.BETA) {
    return channel;
  }
  return getDefaultUpdateChannel(version);
}
