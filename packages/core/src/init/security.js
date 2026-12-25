const path = require("path");
const { fileURLToPath } = require("url");

const TRUSTED_ORIGINS = new Set([
  "https://bilipc.bilibili.com",
]);

function normalizeForCompare(filePath) {
  const resolved = path.resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isPathWithin(targetPath, baseDir) {
  if (typeof targetPath !== "string" || typeof baseDir !== "string" || !targetPath || !baseDir) {
    return false;
  }
  const target = normalizeForCompare(targetPath);
  const base = normalizeForCompare(baseDir);
  return target === base || target.startsWith(base + path.sep);
}

function getDefaultClientRoots() {
  const roots = [];
  if (process.resourcesPath) {
    roots.push(process.resourcesPath);
  }
  try {
    const electron = require("electron");
    if (electron?.app) {
      if (typeof electron.app.getAppPath === "function") {
        roots.push(electron.app.getAppPath());
      }
      if (typeof electron.app.getPath === "function") {
        roots.push(path.join(electron.app.getPath("userData"), "resource"));
      }
    }
  } catch {}
  return roots.filter(Boolean);
}

function isTrustedAppUrl(rawUrl, clientRoots = null) {
  if (typeof rawUrl !== "string" || !rawUrl) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (TRUSTED_ORIGINS.has(parsed.origin)) {
    return true;
  }
  if (parsed.protocol === "file:") {
    try {
      const filePath = fileURLToPath(parsed);
      const roots = Array.isArray(clientRoots) ? clientRoots : getDefaultClientRoots();
      return roots.some((root) => isPathWithin(filePath, root));
    } catch {
      return false;
    }
  }
  return false;
}

function isClientIndex(url) {
  if (!isTrustedAppUrl(url)) return false;
  const { protocol, pathname } = new URL(url);
  return protocol === "file:" ? pathname.endsWith("/index.html") : pathname === "/index.html";
}

function isBilibiliWebUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return host === "bilibili.com" || host.endsWith(".bilibili.com");
}

function isTrustedMainFrame(event, clientRoots = null) {
  const frame = event?.senderFrame;
  const mainFrame = event?.sender?.mainFrame;
  if (!frame || !mainFrame || frame !== mainFrame) {
    return false;
  }
  return isTrustedAppUrl(frame.url, clientRoots);
}

function assertTrustedMainFrame(event, action = "IPC", clientRoots = null) {
  if (!isTrustedMainFrame(event, clientRoots)) {
    throw new Error(`拒绝来自非受信任上下文的调用: ${action}`);
  }
}

function validateExternalUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new Error("无效的外部链接");
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("无效的外部链接");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`不允许打开该协议的链接: ${parsed.protocol}`);
  }
  return parsed.href;
}

function isSafeExternalUrl(rawUrl) {
  try {
    validateExternalUrl(rawUrl);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  TRUSTED_ORIGINS,
  isPathWithin,
  isTrustedAppUrl,
  isClientIndex,
  isBilibiliWebUrl,
  isTrustedMainFrame,
  assertTrustedMainFrame,
  validateExternalUrl,
  isSafeExternalUrl,
};
