const { getProfilePath } = require("./paths.js");
const fs = require("fs");
const path = require("path");
const os = require("os");
const https = require("https");
const crypto = require("crypto");
const log = require("./clientLog.js");
const { extractZipSafely, validateDirectoryTree } = require("./zip.js");

const GITHUB_REPO = "JoinChang/BiliLoader";
const REPO_PATH_PREFIX = `/${GITHUB_REPO.toLowerCase()}/`;
const API_REPO_PATH_PREFIX = `/repos/${GITHUB_REPO.toLowerCase()}/`;
const RELEASES_API = `https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=20`;
const RELEASES_ATOM_URL = `https://github.com/${GITHUB_REPO}/releases.atom`;
const UPDATE_CHANNELS = Object.freeze({
  STABLE: "stable",
  BETA: "beta",
});
const REDIRECT_ASSET_HOSTS = new Set([
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 60000;
const MAX_UPDATE_BYTES = 100 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 256 * 1024 * 1024;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const PRESERVE_NAMES = new Set([".git", "node_modules"]);
const IGNORED_TOP_ENTRIES = new Set(["__MACOSX", ".DS_Store", "Thumbs.db"]);
const PENDING_MANIFEST_FILE = ".bililoader-update-manifest.json";
const ALLOWED_UPDATE_TOP_ENTRIES = new Set([
  "packages",
  "plugins",
  "scripts",
  "package.json",
  "setup.cmd",
  "setup.sh",
  "README.md",
  "LICENSE",
]);

let cachedApiReleases = null;
const verifiedUpdateTargets = new Map();
let updateInProgress = false;
const PROGRESS_THROTTLE_MS = 60;

// GitHub 标签允许 v 前缀。排序忽略构建标识，校验安装包时保留它。
const VERSION_PATTERN = /^[vV]?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:-([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*))?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?$/;

function parseReleaseTag(version) {
  const match = typeof version === "string" && VERSION_PATTERN.exec(version);
  if (!match) return null;
  const prerelease = match[2] ? match[2].split(".") : [];
  if (prerelease.some(id => /^0\d+$/.test(id))) return null;
  return { core: match[1].split("."), prerelease, exact: version.replace(/^v/i, "") };
}

function parseVersion(version) {
  const parsed = parseReleaseTag(version);
  if (!parsed) throw new Error("无效的版本号：" + version);
  return parsed;
}

function compareNumeric(left, right) {
  if (left.length !== right.length) return right.length - left.length;
  return left === right ? 0 : (right > left ? 1 : -1);
}

function comparePrerelease(leftIds, rightIds) {
  const len = Math.max(leftIds.length, rightIds.length);
  for (let i = 0; i < len; i++) {
    if (i >= leftIds.length) return 1;
    if (i >= rightIds.length) return -1;
    const leftId = leftIds[i];
    const rightId = rightIds[i];
    if (leftId === rightId) continue;
    const leftNumeric = /^\d+$/.test(leftId);
    const rightNumeric = /^\d+$/.test(rightId);
    if (leftNumeric && rightNumeric) return compareNumeric(leftId, rightId);
    if (leftNumeric) return 1;
    if (rightNumeric) return -1;
    return rightId > leftId ? 1 : -1;
  }
  return 0;
}

function compareVersions(current, latest) {
  const left = parseVersion(current);
  const right = parseVersion(latest);
  for (let i = 0; i < left.core.length; i++) {
    const diff = compareNumeric(left.core[i], right.core[i]);
    if (diff !== 0) return diff;
  }
  if (left.prerelease.length > 0 && right.prerelease.length === 0) return 1;
  if (left.prerelease.length === 0 && right.prerelease.length > 0) return -1;
  return comparePrerelease(left.prerelease, right.prerelease);
}

function normalizeUpdateChannel(channel, version) {
  if (channel === UPDATE_CHANNELS.STABLE || channel === UPDATE_CHANNELS.BETA) {
    return channel;
  }
  return parseVersion(version).prerelease.length > 0
    ? UPDATE_CHANNELS.BETA
    : UPDATE_CHANNELS.STABLE;
}

function pickReleaseZipUrl(release) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const zipAssets = assets.filter((asset) =>
    typeof asset?.name === "string"
    && asset.name.toLowerCase().endsWith(".zip")
    && typeof asset.browser_download_url === "string"
  );
  const releaseZip = zipAssets.find((asset) => /^BiliLoader-.*\.zip$/i.test(asset.name))
    || zipAssets.find((asset) => !/source/i.test(asset.name))
    || zipAssets[0];
  return releaseZip?.browser_download_url || release?.zipball_url || null;
}

function pickReleaseSumsUrl(release) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const sumsAsset = assets.find((asset) =>
    typeof asset?.name === "string"
    && asset.name.toUpperCase() === "SHA256SUMS.TXT"
    && typeof asset.browser_download_url === "string"
  );
  return sumsAsset?.browser_download_url || null;
}

function pickTargetRelease(published, channel) {
  if (published.length === 0) return null;
  const candidates = channel === UPDATE_CHANNELS.BETA
    ? published
    : published.filter((release) => !release.prerelease);
  if (candidates.length === 0) return null;
  return candidates.reduce((best, release) =>
    compareVersions(best.tag_name, release.tag_name) > 0 ? release : best
  );
}

function normalizeHeaders(rawHeaders) {
  const out = {};
  for (const [key, value] of Object.entries(rawHeaders || {})) {
    out[key.toLowerCase()] = Array.isArray(value) ? value[0] : value;
  }
  return out;
}

function validateUrl(url, { allowRedirectAsset = false } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`无效的 URL: ${url}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error("仅支持 HTTPS 下载");
  }
  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();

  if (host === "github.com" || host === "codeload.github.com") {
    if (!pathname.startsWith(REPO_PATH_PREFIX)) {
      throw new Error(`不允许的更新仓库路径: ${parsed.pathname}`);
    }
    return parsed;
  }
  if (host === "api.github.com") {
    if (!pathname.startsWith(API_REPO_PATH_PREFIX)) {
      throw new Error(`不允许的 API 路径: ${parsed.pathname}`);
    }
    return parsed;
  }
  if (allowRedirectAsset && REDIRECT_ASSET_HOSTS.has(host)) {
    return parsed;
  }
  throw new Error(`不允许的下载源: ${parsed.hostname}`);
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

function createProgressReporter(onProgress) {
  let lastEmitAt = 0;
  let lastPhase = null;
  return (payload, force = false) => {
    if (typeof onProgress !== "function") return;
    const now = Date.now();
    if (!force && payload.phase === lastPhase && now - lastEmitAt < PROGRESS_THROTTLE_MS) {
      return;
    }
    lastEmitAt = now;
    lastPhase = payload.phase;
    try {
      onProgress(payload);
    } catch {}
  };
}

function downloadViaElectronNet(url, dest, emitProgress) {
  validateUrl(url);
  const net = getElectronNet();
  return new Promise((resolve, reject) => {
    let settled = false;
    let redirects = 0;
    let receivedBytes = 0;
    let totalBytes = 0;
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
        resolve({ receivedBytes, totalBytes: totalBytes || receivedBytes });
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
        validateUrl(redirectUrl, { allowRedirectAsset: true });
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
      const resHeaders = normalizeHeaders(res.headers);
      totalBytes = parseInt(resHeaders["content-length"], 10) || 0;
      emitProgress({
        phase: "downloading",
        receivedBytes: 0,
        totalBytes,
        percent: totalBytes > 0 ? 0 : null,
      }, true);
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
        emitProgress({
          phase: "downloading",
          receivedBytes,
          totalBytes,
          percent: totalBytes > 0 ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100)) : null,
        });
      });
      res.on("end", () => {
        emitProgress({
          phase: "downloading",
          receivedBytes,
          totalBytes: totalBytes || receivedBytes,
          percent: 100,
        }, true);
        fileStream.end(() => finish(null));
      });
      res.on("error", (err) => finish(err));
    });

    req.on("error", (err) => finish(err));
    req.end();
  });
}

function downloadViaNode(url, dest, emitProgress, redirects = 0) {
  if (redirects > MAX_REDIRECTS) {
    return Promise.reject(new Error("重定向次数过多"));
  }
  const parsed = validateUrl(url, { allowRedirectAsset: redirects > 0 });
  return new Promise((resolve, reject) => {
    let settled = false;
    let receivedBytes = 0;
    let totalBytes = 0;
    let fileStream = null;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      if (err) {
        if (fileStream) {
          fileStream.destroy();
          fs.rmSync(dest, { force: true });
        }
        reject(err);
      } else {
        resolve(result || { receivedBytes, totalBytes: totalBytes || receivedBytes });
      }
    };

    const req = https.get(parsed, {
      headers: { "User-Agent": "BiliLoader" },
      timeout: REQUEST_TIMEOUT_MS,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        try {
          const nextUrl = new URL(res.headers.location, parsed).toString();
          downloadViaNode(nextUrl, dest, emitProgress, redirects + 1).then((r) => finish(null, r), finish);
        } catch (error) {
          finish(error);
        }
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        finish(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const resHeaders = normalizeHeaders(res.headers);
      totalBytes = parseInt(resHeaders["content-length"], 10) || 0;
      emitProgress({
        phase: "downloading",
        receivedBytes: 0,
        totalBytes,
        percent: totalBytes > 0 ? 0 : null,
      }, true);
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
        emitProgress({
          phase: "downloading",
          receivedBytes,
          totalBytes,
          percent: totalBytes > 0 ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100)) : null,
        });
      });
      res.on("end", () => {
        emitProgress({
          phase: "downloading",
          receivedBytes,
          totalBytes: totalBytes || receivedBytes,
          percent: 100,
        }, true);
        fileStream.end(() => finish(null));
      });
      res.on("error", finish);
    });

    req.on("timeout", () => req.destroy(new Error("下载超时")));
    req.on("error", finish);
  });
}

function download(url, dest, emitProgress) {
  return getElectronNet()
    ? downloadViaElectronNet(url, dest, emitProgress)
    : downloadViaNode(url, dest, emitProgress);
}

function fetchTextViaElectronNet(url, headers = {}) {
  validateUrl(url);
  const net = getElectronNet();
  return new Promise((resolve, reject) => {
    let settled = false;
    let redirects = 0;
    let receivedBytes = 0;
    const chunks = [];

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(result);
    };

    const req = net.request({ method: "GET", url, redirect: "manual" });
    req.setHeader("User-Agent", "BiliLoader");
    for (const [key, value] of Object.entries(headers)) {
      if (value) req.setHeader(key, value);
    }

    const timer = setTimeout(() => {
      req.abort();
      finish(new Error("请求超时"));
    }, REQUEST_TIMEOUT_MS);

    req.on("redirect", (_statusCode, _method, redirectUrl) => {
      redirects += 1;
      if (redirects > MAX_REDIRECTS) {
        req.abort();
        finish(new Error("重定向次数过多"));
        return;
      }
      try {
        validateUrl(redirectUrl, { allowRedirectAsset: true });
        req.followRedirect();
      } catch (err) {
        req.abort();
        finish(err);
      }
    });

    req.on("response", (res) => {
      const statusCode = res.statusCode;
      const resHeaders = normalizeHeaders(res.headers);
      res.on("data", (chunk) => {
        receivedBytes += chunk.length;
        if (receivedBytes > MAX_TEXT_BYTES) {
          req.abort();
          finish(new Error("响应体体积超出限制"));
          return;
        }
        chunks.push(Buffer.from(chunk));
      });
      res.on("end", () => {
        finish(null, {
          statusCode,
          headers: resHeaders,
          body: Buffer.concat(chunks).toString("utf-8"),
        });
      });
      res.on("error", (err) => finish(err));
    });

    req.on("error", (err) => finish(err));
    req.end();
  });
}

function fetchTextViaNode(url, headers = {}, redirects = 0) {
  if (redirects > MAX_REDIRECTS) {
    return Promise.reject(new Error("重定向次数过多"));
  }
  const parsed = validateUrl(url, { allowRedirectAsset: redirects > 0 });
  return new Promise((resolve, reject) => {
    let settled = false;
    let receivedBytes = 0;
    const chunks = [];

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(result);
    };

    const reqHeaders = { "User-Agent": "BiliLoader" };
    for (const [key, value] of Object.entries(headers)) {
      if (value) reqHeaders[key] = value;
    }

    const req = https.get(parsed, {
      headers: reqHeaders,
      timeout: REQUEST_TIMEOUT_MS,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        try {
          const nextUrl = new URL(res.headers.location, parsed).toString();
          fetchTextViaNode(nextUrl, headers, redirects + 1).then((r) => finish(null, r), finish);
        } catch (error) {
          finish(error);
        }
        return;
      }
      const statusCode = res.statusCode;
      const resHeaders = normalizeHeaders(res.headers);
      res.on("data", (chunk) => {
        receivedBytes += chunk.length;
        if (receivedBytes > MAX_TEXT_BYTES) {
          req.destroy();
          finish(new Error("响应体体积超出限制"));
          return;
        }
        chunks.push(Buffer.from(chunk));
      });
      res.on("end", () => {
        finish(null, {
          statusCode,
          headers: resHeaders,
          body: Buffer.concat(chunks).toString("utf-8"),
        });
      });
      res.on("error", finish);
    });

    req.on("timeout", () => req.destroy(new Error("请求超时")));
    req.on("error", finish);
  });
}

function fetchText(url, headers = {}) {
  return getElectronNet() ? fetchTextViaElectronNet(url, headers) : fetchTextViaNode(url, headers);
}

function parseReleasesAtom(xml) {
  const releases = [];
  const entryPattern = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let entryMatch;
  while ((entryMatch = entryPattern.exec(xml)) !== null) {
    const entry = entryMatch[1];
    const linkMatch = entry.match(/<link\b[^>]*href="([^"]*\/releases\/tag\/([^"]+))"[^>]*>/i);
    if (!linkMatch) continue;
    const htmlUrl = linkMatch[1];
    const tagName = decodeURIComponent(linkMatch[2]);
    const version = parseReleaseTag(tagName);
    if (!version) continue;
    releases.push({
      tag_name: tagName,
      prerelease: version.prerelease.length > 0,
      draft: false,
      body: "",
      html_url: htmlUrl,
      zipUrl: null,
    });
  }
  return releases;
}

function pickReleaseZipFromHtml(html) {
  const hrefs = [];
  const pattern = /href="([^"]+\.zip)"/gi;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    const href = match[1];
    hrefs.push(href.startsWith("http") ? href : `https://github.com${href}`);
  }
  const downloadZips = hrefs.filter((url) => url.includes("/releases/download/"));
  return downloadZips.find((url) => /\/BiliLoader-[^/]+\.zip$/i.test(url))
    || downloadZips.find((url) => !/source/i.test(url))
    || downloadZips[0]
    || hrefs.find((url) => url.includes("/archive/refs/tags/"))
    || null;
}

function pickReleaseSumsFromHtml(html) {
  const pattern = /href="([^"]*\/releases\/download\/[^"]*SHA256SUMS\.txt)"/i;
  const match = html.match(pattern);
  if (!match) return null;
  const href = match[1];
  return href.startsWith("http") ? href : `https://github.com${href}`;
}

function parseSha256Sums(content, targetFileName) {
  const expectedName = String(targetFileName || "").toLowerCase();
  for (const rawLine of String(content || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const digest = match[1].toLowerCase();
    const name = path.posix.basename(match[2].trim().replace(/\\/g, "/")).toLowerCase();
    if (name === expectedName) {
      return digest;
    }
  }
  return null;
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function verifyDigestEqual(actualHex, expectedHex) {
  if (typeof actualHex !== "string" || typeof expectedHex !== "string") return false;
  const a = Buffer.from(actualHex.toLowerCase(), "utf8");
  const b = Buffer.from(expectedHex.toLowerCase(), "utf8");
  return a.length === 64 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function verifyDownloadedZipChecksum(zipUrl, sumsUrl, zipPath) {
  if (!sumsUrl) {
    throw new Error("该版本缺少 SHA256SUMS.txt 校验文件，拒绝安装未经校验的更新包");
  }
  validateUrl(sumsUrl);
  const res = await fetchText(sumsUrl, { Accept: "text/plain" });
  if (res.statusCode !== 200) {
    throw new Error(`获取 SHA256SUMS.txt 失败: HTTP ${res.statusCode}`);
  }
  const fileName = path.posix.basename(new URL(zipUrl).pathname);
  const expectedDigest = parseSha256Sums(res.body, fileName);
  if (!expectedDigest) {
    throw new Error(`SHA256SUMS.txt 中未找到 ${fileName} 的校验记录`);
  }
  const actualDigest = sha256File(zipPath);
  if (!verifyDigestEqual(actualDigest, expectedDigest)) {
    throw new Error("更新包 SHA-256 校验失败，文件可能已损坏或被篡改");
  }
  return actualDigest;
}

async function fetchReleasesFromApi() {
  const headers = { Accept: "application/vnd.github+json" };
  if (cachedApiReleases?.etag) {
    headers["If-None-Match"] = cachedApiReleases.etag;
  }
  const res = await fetchText(RELEASES_API, headers);
  if (res.statusCode === 304 && cachedApiReleases) {
    return { ok: true, releases: cachedApiReleases.releases };
  }
  if (res.statusCode === 200) {
    const data = JSON.parse(res.body);
    if (!Array.isArray(data)) {
      throw new Error("GitHub API 返回格式异常");
    }
    const releases = data
      .filter((release) => release && !release.draft && parseReleaseTag(release.tag_name))
      .map((release) => ({
        tag_name: release.tag_name,
        prerelease: Boolean(release.prerelease),
        draft: false,
        body: release.body || "",
        html_url: release.html_url || null,
        zipUrl: pickReleaseZipUrl(release),
        sumsUrl: pickReleaseSumsUrl(release),
      }));
    cachedApiReleases = { etag: res.headers.etag || null, releases };
    return { ok: true, releases };
  }
  return { ok: false, statusCode: res.statusCode };
}

async function fetchReleasesFromAtom() {
  const res = await fetchText(RELEASES_ATOM_URL, { Accept: "application/atom+xml, application/xml" });
  if (res.statusCode !== 200) {
    throw new Error(`获取 GitHub Releases 列表失败: HTTP ${res.statusCode}`);
  }
  return parseReleasesAtom(res.body);
}

async function fetchReleaseAssetsFromHtml(tagName) {
  const url = `https://github.com/${GITHUB_REPO}/releases/expanded_assets/${encodeURIComponent(tagName)}`;
  const res = await fetchText(url, { Accept: "text/html" });
  if (res.statusCode !== 200) {
    throw new Error(`获取更新包地址失败: HTTP ${res.statusCode}`);
  }
  return {
    zipUrl: pickReleaseZipFromHtml(res.body),
    sumsUrl: pickReleaseSumsFromHtml(res.body),
  };
}

async function checkBiliLoaderUpdate({ channel } = {}) {
  const current = require("../../package.json").version;
  const resolvedChannel = normalizeUpdateChannel(channel, current);

  let published;
  const apiResult = await fetchReleasesFromApi();
  if (apiResult.ok) {
    published = apiResult.releases;
  } else if (apiResult.statusCode === 403 || apiResult.statusCode === 429) {
    log.info(`[BiliLoader] GitHub API 返回 ${apiResult.statusCode}，回退到 Releases Atom 源`);
    published = await fetchReleasesFromAtom();
  } else {
    throw new Error(`GitHub API 请求失败: HTTP ${apiResult.statusCode}`);
  }

  const target = pickTargetRelease(published, resolvedChannel);
  if (!target) {
    return {
      hasUpdate: false,
      channel: resolvedChannel,
      hasPrerelease: published.some((release) => release.prerelease),
      current,
      latest: null,
      body: "",
      url: null,
      zipUrl: null,
    };
  }

  const hasNewer = compareVersions(current, target.tag_name) > 0;
  let zipUrl = target.zipUrl;
  let sumsUrl = target.sumsUrl || null;
  if (hasNewer && (!zipUrl || !sumsUrl)) {
    const htmlAssets = await fetchReleaseAssetsFromHtml(target.tag_name);
    zipUrl = zipUrl || htmlAssets.zipUrl;
    sumsUrl = sumsUrl || htmlAssets.sumsUrl;
  }
  if (hasNewer && zipUrl) {
    validateUrl(zipUrl);
    if (sumsUrl) validateUrl(sumsUrl);
    verifiedUpdateTargets.set(zipUrl, {
      tagName: target.tag_name,
      zipUrl,
      sumsUrl,
    });
  }

  return {
    hasUpdate: Boolean(zipUrl) && hasNewer,
    channel: resolvedChannel,
    hasPrerelease: Boolean(target.prerelease),
    current,
    latest: target.tag_name,
    body: target.body || "",
    url: target.html_url,
    zipUrl,
  };
}

function extractZip(zipPath, destDir) {
  extractZipSafely(zipPath, destDir, {
    maxEntries: 5000,
    maxTotalBytes: MAX_EXTRACTED_BYTES,
  });
}

function validateExtractedTree(rootDir, currentDir = rootDir) {
  validateDirectoryTree(rootDir, currentDir);
}

function collectFileHashes(rootDir, currentDir = rootDir, result = Object.create(null)) {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name === PENDING_MANIFEST_FILE) continue;
    const fullPath = path.join(currentDir, entry.name);
    const stat = fs.lstatSync(fullPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`不允许的符号链接: ${fullPath}`);
    }
    if (stat.isDirectory()) {
      collectFileHashes(rootDir, fullPath, result);
    } else if (stat.isFile()) {
      const rel = path.relative(rootDir, fullPath).replace(/\\/g, "/");
      result[rel] = sha256File(fullPath);
    }
  }
  return result;
}

function writePendingManifest(pendingDir, { tagName, zipSha256 }) {
  const files = collectFileHashes(pendingDir);
  const manifest = {
    version: tagName || null,
    zipSha256: zipSha256 || null,
    createdAt: new Date().toISOString(),
    files,
  };
  fs.writeFileSync(
    path.join(pendingDir, PENDING_MANIFEST_FILE),
    JSON.stringify(manifest, null, 2),
    "utf8"
  );
}

function verifyPendingManifest(pendingDir) {
  const manifestPath = path.join(pendingDir, PENDING_MANIFEST_FILE);
  if (!fs.existsSync(manifestPath) || fs.lstatSync(manifestPath).isSymbolicLink()) {
    throw new Error("待应用更新缺少完整性清单，已拒绝应用");
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (!manifest || typeof manifest !== "object" || !manifest.files || typeof manifest.files !== "object") {
    throw new Error("待应用更新完整性清单格式无效");
  }
  const actualFiles = collectFileHashes(pendingDir);
  const expectedKeys = Object.keys(manifest.files);
  const actualKeys = Object.keys(actualFiles);
  if (expectedKeys.length === 0 || expectedKeys.length !== actualKeys.length) {
    throw new Error("待应用更新文件集合与清单不一致");
  }
  for (const rel of expectedKeys) {
    if (!Object.hasOwn(actualFiles, rel) || !verifyDigestEqual(actualFiles[rel], manifest.files[rel])) {
      throw new Error(`待应用更新文件校验失败: ${rel}`);
    }
  }
  return manifest;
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

function cleanupUpdateDir(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    console.error(`[BiliLoader] 清理更新目录失败 ${dir}:`, error.message);
  }
}

// 将原文件改名备份在同一文件系统，失败时按相反顺序恢复。
function syncUpdateFiles(pendingDir, home, backupDir, changes) {
  function backup(target, exists) {
    let saved = null;
    if (exists) {
      saved = path.join(backupDir, path.relative(home, target));
      fs.mkdirSync(path.dirname(saved), { recursive: true });
      fs.renameSync(target, saved);
    }
    changes.push({ target, saved });
  }

  function sync(src, dest) {
    const entries = fs.readdirSync(src, { withFileTypes: true });
    // 根目录及 packages 只更新包内提供的项目，保留 packages/mcp 等同级目录。
    if (dest !== home && dest !== path.join(home, "packages")) {
      const names = new Set(entries.map(entry => entry.name));
      for (const name of fs.readdirSync(dest)) {
        if (!PRESERVE_NAMES.has(name) && !names.has(name)) backup(path.join(dest, name), true);
      }
    }
    for (const entry of entries) {
      const name = entry.name;
      if (dest === home && !ALLOWED_UPDATE_TOP_ENTRIES.has(name)) continue;
      if (PRESERVE_NAMES.has(name) || name === PENDING_MANIFEST_FILE) continue;
      const source = path.join(src, name);
      const target = path.join(dest, name);
      const existing = fs.lstatSync(target, { throwIfNoEntry: false });
      if (entry.isSymbolicLink() || existing?.isSymbolicLink()) {
        throw new Error(`拒绝同步符号链接: ${target}`);
      }
      if (entry.isDirectory()) {
        if (!existing?.isDirectory()) {
          backup(target, Boolean(existing));
          fs.mkdirSync(target);
        }
        sync(source, target);
      } else {
        backup(target, Boolean(existing));
        fs.cpSync(source, target);
      }
    }
  }

  sync(pendingDir, home);
}

function rollbackUpdate(changes) {
  let restored = true;
  for (const { target, saved } of changes.reverse()) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      if (saved) fs.renameSync(saved, target);
    } catch (error) {
      restored = false;
      console.error(`[BiliLoader] 恢复文件失败 ${target}:`, error.message);
    }
  }
  return restored;
}

/**
 * 下载并准备更新，下次启动时应用
 */
async function updateBiliLoader(zipUrl, onProgress = null) {
  validateUrl(zipUrl);
  const verifiedTarget = verifiedUpdateTargets.get(zipUrl);
  if (!verifiedTarget) {
    throw new Error("请先检查更新后再下载官方更新包");
  }
  if (updateInProgress) {
    throw new Error("更新正在下载中，请稍候");
  }
  const emitProgress = createProgressReporter(onProgress);
  let tmpDir;
  let stagingPending;
  updateInProgress = true;
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bililoader-update-"));
    const zipPath = path.join(tmpDir, "update.zip");
    const pendingDir = path.join(getProfilePath(), "pending-update");
    log.info("[BiliLoader] 下载更新:", zipUrl);
    emitProgress({ phase: "downloading", receivedBytes: 0, totalBytes: 0, percent: null }, true);
    const stats = await download(zipUrl, zipPath, emitProgress);

    log.info("[BiliLoader] 校验更新包完整性");
    const zipSha256 = await verifyDownloadedZipChecksum(zipUrl, verifiedTarget.sumsUrl, zipPath);

    log.info("[BiliLoader] 解压更新");
    emitProgress({
      phase: "extracting",
      receivedBytes: stats.receivedBytes,
      totalBytes: stats.totalBytes,
      percent: 100,
    }, true);
    await new Promise((resolve) => setImmediate(resolve));

    const extractDir = path.join(tmpDir, "extracted");
    fs.mkdirSync(extractDir, { recursive: true });
    extractZip(zipPath, extractDir);
    validateExtractedTree(extractDir);

    const sourceDir = locateUpdateRoot(extractDir);
    stagingPending = fs.mkdtempSync(`${pendingDir}.staging-`);
    fs.cpSync(sourceDir, stagingPending, { recursive: true });
    validateExtractedTree(stagingPending);
    writePendingManifest(stagingPending, { tagName: verifiedTarget.tagName, zipSha256 });
    const previous = fs.existsSync(pendingDir) ? `${stagingPending}.previous` : null;
    if (previous) fs.renameSync(pendingDir, previous);
    try {
      fs.renameSync(stagingPending, pendingDir);
      stagingPending = null;
    } catch (error) {
      if (previous) fs.renameSync(previous, pendingDir);
      throw error;
    }
    cleanupUpdateDir(previous);

    emitProgress({
      phase: "ready",
      receivedBytes: stats.receivedBytes,
      totalBytes: stats.totalBytes,
      percent: 100,
    }, true);
    log.info("[BiliLoader] 更新已下载，将在下次启动时应用");
    return true;
  } catch (err) {
    emitProgress({ phase: "error", message: err.message || String(err) }, true);
    throw err;
  } finally {
    updateInProgress = false;
    cleanupUpdateDir(stagingPending);
    cleanupUpdateDir(tmpDir);
  }
}

/**
 * 启动时检查并应用待处理的更新
 */
function applyPendingUpdate(profilePath, homePath) {
  const pendingDir = path.join(profilePath, "pending-update");
  if (!fs.existsSync(pendingDir)) return false;

  // 多个实例可能同时启动。先移出公共暂存路径，保证校验、复制和清理使用同一份包。
  const applyingDir = `${pendingDir}.applying-${process.pid}`;
  try {
    fs.renameSync(pendingDir, applyingDir);
  } catch (error) {
    if (error.code !== "ENOENT") console.error("[BiliLoader] 无法读取待应用更新:", error.message);
    return false;
  }

  const home = path.resolve(homePath);
  const changes = [];
  let backupDir;
  try {
    if (fs.lstatSync(applyingDir).isSymbolicLink()) {
      throw new Error("待应用更新目录不能是符号链接");
    }
    validateExtractedTree(applyingDir);
    const manifest = verifyPendingManifest(applyingDir);
    // 用户可能在下载后、重启前已手动升级，应用时以磁盘上的版本为准。
    const target = parseVersion(manifest.version).exact;
    for (const file of ["package.json", "packages/core/package.json"]) {
      if (!Object.hasOwn(manifest.files, file)
        || JSON.parse(fs.readFileSync(path.join(applyingDir, file), "utf8")).version !== target) {
        throw new Error(`更新包 ${file} 与目标版本 ${target} 不一致`);
      }
    }
    const current = JSON.parse(fs.readFileSync(path.join(home, "packages/core/package.json"), "utf8")).version;
    if (compareVersions(current, target) <= 0) {
      cleanupUpdateDir(applyingDir);
      console.log(`[BiliLoader] 当前版本 ${current}，跳过已过期的更新 ${target}`);
      return false;
    }
    backupDir = fs.mkdtempSync(path.join(home, ".bililoader-backup-"));
    syncUpdateFiles(applyingDir, home, backupDir, changes);
  } catch (error) {
    console.error("[BiliLoader] 应用更新失败:", error.message);
    if (!rollbackUpdate(changes)) {
      throw new Error(`更新回滚未完成，原文件备份位于 ${backupDir}`);
    }
    cleanupUpdateDir(backupDir);
    // 校验失败的包直接丢弃。文件占用等错误可在下次启动重试，优先保留新下载的包。
    if ((!backupDir && !error.code) || fs.existsSync(pendingDir)) {
      cleanupUpdateDir(applyingDir);
    } else {
      try {
        fs.renameSync(applyingDir, pendingDir);
      } catch (restoreError) {
        console.error(`[BiliLoader] 恢复暂存包失败，已保留在 ${applyingDir}:`, restoreError.message);
      }
    }
    return false;
  }
  cleanupUpdateDir(backupDir);
  cleanupUpdateDir(applyingDir);
  console.log("[BiliLoader] 更新已应用");
  return true;
}

module.exports = {
  checkBiliLoaderUpdate,
  updateBiliLoader,
  applyPendingUpdate,
  validateUrl,
  extractZip,
  locateUpdateRoot,
  parseReleasesAtom,
  pickReleaseZipFromHtml,
  pickReleaseSumsFromHtml,
  parseSha256Sums,
  writePendingManifest,
  verifyPendingManifest,
  compareVersions,
  parseVersion,
  createProgressReporter,
};
