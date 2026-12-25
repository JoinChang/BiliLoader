const fs = require("fs");
const path = require("path");
const os = require("os");
const https = require("https");
const { execFileSync } = require("child_process");
const log = require("./clientLog.js");

const ALLOWED_HOSTS = new Set([
  "github.com",
  "api.github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 60000;
const MAX_UPDATE_BYTES = 100 * 1024 * 1024;
const PRESERVE_NAMES = new Set([".git", "node_modules"]);
const IGNORED_TOP_ENTRIES = new Set(["__MACOSX", ".DS_Store", "Thumbs.db"]);

function validateUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`无效的 URL: ${url}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error("仅支持 HTTPS 下载");
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new Error(`不允许的下载源: ${parsed.hostname}`);
  }
  return parsed;
}

function getElectronNet() {
  try {
    const electron = require("electron");
    if (electron?.net && typeof electron.net.request === "function" && electron.app?.isReady?.()) {
      return electron.net;
    }
  } catch {}
  return null;
}

function downloadViaElectronNet(url, dest) {
  validateUrl(url);
  const net = getElectronNet();
  return new Promise((resolve, reject) => {
    let settled = false;
    let redirects = 0;
    let receivedBytes = 0;
    let fileStream = null;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        if (fileStream) {
          fileStream.destroy();
          fs.rmSync(dest, { force: true });
        }
        reject(err);
      } else {
        resolve();
      }
    };

    const req = net.request({ method: "GET", url, redirect: "manual" });
    req.setHeader("User-Agent", "BiliLoader");

    const timer = setTimeout(() => {
      req.abort();
      finish(new Error("下载超时"));
    }, REQUEST_TIMEOUT_MS);

    req.on("redirect", (_statusCode, _method, redirectUrl) => {
      redirects += 1;
      if (redirects > MAX_REDIRECTS) {
        req.abort();
        finish(new Error("重定向次数过多"));
        return;
      }
      try {
        validateUrl(redirectUrl);
        req.followRedirect();
      } catch (err) {
        req.abort();
        finish(err);
      }
    });

    req.on("response", (res) => {
      if (res.statusCode !== 200) {
        res.resume?.();
        finish(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      fileStream = fs.createWriteStream(dest);
      fileStream.on("error", (err) => {
        req.abort();
        finish(err);
      });
      res.on("data", (chunk) => {
        receivedBytes += chunk.length;
        if (receivedBytes > MAX_UPDATE_BYTES) {
          req.abort();
          finish(new Error("更新包体积超出限制"));
          return;
        }
        fileStream.write(chunk);
      });
      res.on("end", () => fileStream.end(() => finish(null)));
      res.on("error", (err) => finish(err));
    });

    req.on("error", (err) => finish(err));
    req.end();
  });
}

function downloadViaNode(url, dest, redirects = 0) {
  if (redirects > MAX_REDIRECTS) {
    return Promise.reject(new Error("重定向次数过多"));
  }
  const parsed = validateUrl(url);
  return new Promise((resolve, reject) => {
    let settled = false;
    let receivedBytes = 0;
    let fileStream = null;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (err) {
        if (fileStream) {
          fileStream.destroy();
          fs.rmSync(dest, { force: true });
        }
        reject(err);
      } else {
        resolve();
      }
    };

    const req = https.get(parsed, {
      headers: { "User-Agent": "BiliLoader" },
      timeout: REQUEST_TIMEOUT_MS,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, parsed).toString();
        downloadViaNode(nextUrl, dest, redirects + 1).then(() => finish(null), finish);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        finish(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      fileStream = fs.createWriteStream(dest);
      fileStream.on("error", (err) => {
        req.destroy();
        finish(err);
      });
      res.on("data", (chunk) => {
        receivedBytes += chunk.length;
        if (receivedBytes > MAX_UPDATE_BYTES) {
          req.destroy();
          finish(new Error("更新包体积超出限制"));
          return;
        }
        fileStream.write(chunk);
      });
      res.on("end", () => fileStream.end(() => finish(null)));
      res.on("error", finish);
    });

    req.on("timeout", () => req.destroy(new Error("下载超时")));
    req.on("error", finish);
  });
}

function download(url, dest) {
  return getElectronNet() ? downloadViaElectronNet(url, dest) : downloadViaNode(url, dest);
}

function extractZip(zipPath, destDir) {
  if (process.platform === "win32") {
    const systemTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    if (fs.existsSync(systemTar)) {
      execFileSync(systemTar, ["-xf", zipPath, "-C", destDir], {
        timeout: 60000,
        windowsHide: true,
      });
      return;
    }
    const powershell = path.join(
      process.env.SystemRoot || "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe"
    );
    execFileSync(powershell, [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:BILILOADER_ZIP_SRC, $env:BILILOADER_ZIP_DEST)",
    ], {
      env: { ...process.env, BILILOADER_ZIP_SRC: zipPath, BILILOADER_ZIP_DEST: destDir },
      timeout: 60000,
      windowsHide: true,
    });
  } else {
    execFileSync("unzip", ["-o", zipPath, "-d", destDir], { timeout: 60000 });
  }
}

function validateExtractedTree(rootDir, currentDir = rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const entryPath = path.resolve(currentDir, entry.name);
    if (!entryPath.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`解压文件路径不合法: ${entryPath}`);
    }
    if (entry.isSymbolicLink()) {
      throw new Error(`不允许的符号链接: ${entryPath}`);
    }
    if (entry.isDirectory()) validateExtractedTree(rootDir, entryPath);
  }
}

function locateUpdateRoot(extractDir) {
  const hasCore = (dir) =>
    fs.existsSync(path.join(dir, "packages", "core", "src", "entry.js"))
    && fs.existsSync(path.join(dir, "packages", "core", "package.json"));

  if (hasCore(extractDir)) return extractDir;

  const entries = fs.readdirSync(extractDir, { withFileTypes: true })
    .filter((entry) => !IGNORED_TOP_ENTRIES.has(entry.name));
  if (entries.length === 1 && entries[0].isDirectory()) {
    const candidate = path.join(extractDir, entries[0].name);
    if (hasCore(candidate)) return candidate;
  }

  throw new Error("更新包缺少有效的 BiliLoader 核心文件");
}

function syncDirectoryPreserving(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const srcEntries = new Map(
    fs.readdirSync(srcDir, { withFileTypes: true })
      .filter((entry) => !PRESERVE_NAMES.has(entry.name))
      .map((entry) => [entry.name, entry])
  );

  for (const existing of fs.readdirSync(destDir, { withFileTypes: true })) {
    if (PRESERVE_NAMES.has(existing.name)) continue;
    if (!srcEntries.has(existing.name)) {
      fs.rmSync(path.join(destDir, existing.name), { recursive: true, force: true });
    }
  }

  for (const [name, entry] of srcEntries) {
    const srcPath = path.join(srcDir, name);
    const destPath = path.join(destDir, name);
    if (entry.isDirectory()) {
      if (fs.existsSync(destPath) && !fs.statSync(destPath).isDirectory()) {
        fs.rmSync(destPath, { force: true });
      }
      syncDirectoryPreserving(srcPath, destPath);
    } else {
      if (fs.existsSync(destPath) && fs.statSync(destPath).isDirectory()) {
        fs.rmSync(destPath, { recursive: true, force: true });
      }
      fs.cpSync(srcPath, destPath);
    }
  }
}

/**
 * 下载并准备更新，下次启动时应用
 */
async function updateBiliLoader(zipUrl) {
  validateUrl(zipUrl);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bililoader-update-"));
  const zipPath = path.join(tmpDir, "update.zip");
  const pendingDir = path.join(BiliLoader.path.profile, "pending-update");

  try {
    log.info("[BiliLoader] 下载更新:", zipUrl);
    await download(zipUrl, zipPath);

    log.info("[BiliLoader] 解压更新");
    const extractDir = path.join(tmpDir, "extracted");
    fs.mkdirSync(extractDir, { recursive: true });
    extractZip(zipPath, extractDir);
    validateExtractedTree(extractDir);

    const sourceDir = locateUpdateRoot(extractDir);
    const stagingPending = `${pendingDir}.staging`;
    fs.rmSync(stagingPending, { recursive: true, force: true });
    fs.cpSync(sourceDir, stagingPending, { recursive: true });
    fs.rmSync(pendingDir, { recursive: true, force: true });
    fs.renameSync(stagingPending, pendingDir);

    log.info("[BiliLoader] 更新已下载，将在下次启动时应用");
    return true;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * 启动时检查并应用待处理的更新
 */
function applyPendingUpdate(profilePath, homePath) {
  const pendingDir = path.join(profilePath, "pending-update");
  if (!fs.existsSync(pendingDir)) return false;

  try {
    const resolvedHome = path.resolve(homePath);

    for (const entry of fs.readdirSync(pendingDir, { withFileTypes: true })) {
      if (PRESERVE_NAMES.has(entry.name)) continue;
      const src = path.join(pendingDir, entry.name);
      const dest = path.resolve(resolvedHome, entry.name);
      if (!dest.startsWith(resolvedHome + path.sep)) continue;

      if (entry.name === "packages" && entry.isDirectory()) {
        // 仅同步更新包内包含的子包，避免误删开发环境的同级子包（如 packages/mcp）
        fs.mkdirSync(dest, { recursive: true });
        for (const sub of fs.readdirSync(src, { withFileTypes: true })) {
          if (PRESERVE_NAMES.has(sub.name)) continue;
          const subSrc = path.join(src, sub.name);
          const subDest = path.resolve(dest, sub.name);
          if (!subDest.startsWith(dest + path.sep)) continue;
          if (sub.isDirectory()) {
            syncDirectoryPreserving(subSrc, subDest);
          } else {
            fs.cpSync(subSrc, subDest);
          }
        }
      } else if (entry.isDirectory()) {
        syncDirectoryPreserving(src, dest);
      } else {
        if (fs.existsSync(dest) && fs.statSync(dest).isDirectory()) {
          fs.rmSync(dest, { recursive: true, force: true });
        }
        fs.cpSync(src, dest);
      }
    }

    fs.rmSync(pendingDir, { recursive: true, force: true });
    console.log("[BiliLoader] 更新已应用");
    return true;
  } catch (e) {
    console.error("[BiliLoader] 应用更新失败:", e.message);
    return false;
  }
}

module.exports = {
  updateBiliLoader,
  applyPendingUpdate,
  validateUrl,
  extractZip,
  locateUpdateRoot,
};
