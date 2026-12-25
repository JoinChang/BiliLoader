const fs = require("fs");
const os = require("os");
const path = require("path");
const dns = require("dns");
const net = require("net");
const https = require("https");
const electron = require("electron");
const log = require("../init/clientLog.js");
const {
  SOURCE_META_FILE,
  isValidPluginId,
  resolveSafePluginSubpath,
  getPluginManifest,
  scanAllPlugins,
} = require("./manifest.js");
const { isPathWithin, isTrustedAppUrl, isSafeExternalUrl } = require("../init/security.js");
const { extractZipSafely, validateDirectoryTree } = require("../init/zip.js");

const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 30000;
const MAX_JSON_BYTES = 5 * 1024 * 1024;
const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const MAX_EXTRACTED_PLUGIN_BYTES = 100 * 1024 * 1024;
const GITHUB_SHORTHAND_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:([@#])([^\s]+))?$/;
const IGNORED_TOP_ENTRIES = new Set(["__MACOSX", ".DS_Store", "Thumbs.db"]);

function isBlockedIpv4(ip) {
  const parts = String(ip || "").split(".");
  if (parts.length !== 4) return true;
  const nums = parts.map((part) => Number(part));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = nums;
  // 保留 198.18.0.0/15 以兼容 Clash / sing-box TUN Fake-IP
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

function parseIpv6ToBytes(rawIp) {
  const ip = String(rawIp || "").replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  if (!ip) return null;

  let work = ip;
  if (work.includes(".")) {
    const lastColon = work.lastIndexOf(":");
    if (lastColon === -1) return null;
    const ipv4Part = work.slice(lastColon + 1);
    if (net.isIP(ipv4Part) !== 4) return null;
    const octets = ipv4Part.split(".").map((n) => Number(n));
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    work = `${work.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = work.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if ((halves.length === 1 && left.length !== 8) || missing < 0) return null;

  const groups = [...left, ...Array(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(groups[i])) return null;
    const val = parseInt(groups[i], 16);
    bytes[i * 2] = (val >> 8) & 0xff;
    bytes[i * 2 + 1] = val & 0xff;
  }
  return bytes;
}

function isBlockedIpv6(ip) {
  const bytes = parseIpv6ToBytes(ip);
  if (!bytes) return true;

  const isAllZeroPrefix = (count) => {
    for (let i = 0; i < count; i++) {
      if (bytes[i] !== 0) return false;
    }
    return true;
  };

  // :: 和 ::1
  if (isAllZeroPrefix(15) && (bytes[15] === 0 || bytes[15] === 1)) return true;
  // ::ffff:0:0/96 (IPv4-mapped)
  if (isAllZeroPrefix(10) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isBlockedIpv4(`${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`);
  }
  // ::ffff:0:0:0/96 (IPv4-translated)
  if (isAllZeroPrefix(8) && bytes[8] === 0xff && bytes[9] === 0xff && bytes[10] === 0 && bytes[11] === 0) {
    return isBlockedIpv4(`${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`);
  }
  // 64:ff9b::/96 (NAT64)
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytes.slice(4, 12).every((b) => b === 0)) {
    return isBlockedIpv4(`${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`);
  }
  // 2002::/16 (6to4)
  if (bytes[0] === 0x20 && bytes[1] === 0x02) {
    return isBlockedIpv4(`${bytes[2]}.${bytes[3]}.${bytes[4]}.${bytes[5]}`);
  }
  // fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10 (site-local), ff00::/8 (multicast)
  if ((bytes[0] & 0xfe) === 0xfc) return true;
  if (bytes[0] === 0xfe && (bytes[1] & 0x80) === 0x80) return true;
  if (bytes[0] === 0xff) return true;
  // 2001:db8::/32 (documentation)
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
  return false;
}

function isBlockedIp(rawIp) {
  const ip = String(rawIp || "").replace(/^\[|\]$/g, "");
  const family = net.isIP(ip);
  if (family === 4) return isBlockedIpv4(ip);
  if (family === 6) return isBlockedIpv6(ip);
  return false;
}

function isBlockedHostname(rawHost) {
  const host = String(rawHost || "").replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
  if (!host) return true;
  if (
    host === "localhost"
    || host.endsWith(".localhost")
    || host.endsWith(".local")
    || host.endsWith(".internal")
    || host.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (net.isIP(host)) return isBlockedIp(host);
  return false;
}

function validateRemoteUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`无效的链接地址: ${rawUrl}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`仅支持 HTTPS 远程地址: ${parsed.protocol}//${parsed.hostname}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("不支持携带凭据的远程地址");
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error(`不允许访问本地或内网地址: ${parsed.hostname}`);
  }
  return parsed;
}

async function resolveSafeRemoteUrl(rawUrl, { allowProxyDnsFallback = false } = {}) {
  const parsed = validateRemoteUrl(rawUrl);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const literalFamily = net.isIP(host);
  if (literalFamily) {
    return { parsed, address: host, family: literalFamily };
  }

  let records;
  try {
    records = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch (err) {
    if (allowProxyDnsFallback && electron?.session?.defaultSession?.resolveProxy) {
      const proxy = await electron.session.defaultSession.resolveProxy(parsed.toString()).catch(() => "DIRECT");
      if (typeof proxy === "string" && proxy.trim() && proxy.trim().toUpperCase() !== "DIRECT") {
        return { parsed, address: null, family: 0 };
      }
    }
    throw err;
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`域名解析失败: ${parsed.hostname}`);
  }
  for (const record of records) {
    if (isBlockedIp(record.address)) {
      throw new Error(`拒绝访问解析到内网或受限地址的域名: ${parsed.hostname}`);
    }
  }
  return { parsed, address: records[0].address, family: records[0].family };
}

function compareVersions(current, latest) {
  const normalize = (version) => {
    const cleaned = String(version || "0.0.0").trim().replace(/^v/i, "");
    const [corePart, prereleasePart = ""] = cleaned.split("-", 2);
    const core = corePart.split(".").map((segment) => {
      const num = parseInt(segment, 10);
      return Number.isNaN(num) ? 0 : num;
    });
    return { core, prerelease: prereleasePart };
  };

  const left = normalize(current);
  const right = normalize(latest);
  const maxLen = Math.max(left.core.length, right.core.length);
  for (let idx = 0; idx < maxLen; idx++) {
    const diff = (right.core[idx] || 0) - (left.core[idx] || 0);
    if (diff !== 0) return diff;
  }
  if (left.prerelease && !right.prerelease) return 1;
  if (!left.prerelease && right.prerelease) return -1;
  if (left.prerelease !== right.prerelease) {
    return right.prerelease.localeCompare(left.prerelease);
  }
  return 0;
}

function normalizeAuthor(author) {
  if (!author) return null;
  if (typeof author === "string") {
    const trimmed = author.trim();
    return trimmed ? { name: trimmed, link: null } : null;
  }
  if (typeof author === "object" && typeof author.name === "string" && author.name.trim()) {
    const link = typeof author.link === "string" ? author.link : (typeof author.url === "string" ? author.url : null);
    return { name: author.name.trim(), link: link || null };
  }
  return null;
}

function normalizeRepository(repo) {
  if (!repo) return null;
  if (typeof repo === "string") return repo.trim() || null;
  if (typeof repo === "object") {
    if (typeof repo.url === "string" && repo.url.trim()) return repo.url.trim();
    if (typeof repo.repo === "string" && repo.repo.trim()) return repo.repo.trim();
  }
  return null;
}

function parseGithubUrl(parsed) {
  if (parsed.hostname !== "github.com" && parsed.hostname !== "www.github.com") return null;
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, "");
  if (!owner || !repo) return null;

  // 直接指向 zip 附件或源码归档的链接直接按 zip 下载，保留仓库信息供后续检查更新
  if (parsed.pathname.toLowerCase().endsWith(".zip")) {
    return { type: "zip", url: parsed.toString(), github: { owner, repo } };
  }

  if (segments[2] === "releases") {
    if (segments[3] === "tag" && segments[4]) {
      return {
        type: "github",
        owner,
        repo,
        ref: decodeURIComponent(segments.slice(4).join("/")),
        isTag: true,
      };
    }
    return { type: "github", owner, repo, ref: null, isTag: false };
  }

  if (segments[2] === "tree" && segments[3]) {
    return {
      type: "github",
      owner,
      repo,
      ref: decodeURIComponent(segments.slice(3).join("/")),
      isTag: false,
    };
  }

  return { type: "github", owner, repo, ref: null, isTag: false };
}

function parsePluginSource(input) {
  if (input && typeof input === "object") {
    const downloadUrl = typeof input.downloadUrl === "string" && input.downloadUrl.trim()
      ? input.downloadUrl.trim()
      : (typeof input.url === "string" && input.url.trim() ? input.url.trim() : null);
    const repoRaw = normalizeRepository(input.repository);
    const base = downloadUrl
      ? parsePluginSource(downloadUrl)
      : (repoRaw ? parsePluginSource(repoRaw) : null);
    if (!base) {
      throw new Error("缺少有效的插件下载地址或仓库信息");
    }
    if (input.registryUrl) {
      base.registryUrl = input.registryUrl;
    }
    if (repoRaw && !base.github) {
      try {
        const parsedRepo = parsePluginSource(repoRaw);
        if (parsedRepo.type === "github") {
          base.github = { owner: parsedRepo.owner, repo: parsedRepo.repo };
        }
      } catch {
        // 忽略格式不标准的 repository 字段，保留主下载地址
      }
    }
    return base;
  }

  const text = String(input || "").trim();
  if (!text) {
    throw new Error("请输入 GitHub 仓库或插件下载链接");
  }

  if (/^https?:\/\//i.test(text)) {
    const parsed = validateRemoteUrl(text);
    const github = parseGithubUrl(parsed);
    if (github) return github;
    return { type: "zip", url: parsed.toString() };
  }

  const match = text.match(GITHUB_SHORTHAND_RE);
  if (match) {
    const [, owner, repo, sep, ref] = match;
    return {
      type: "github",
      owner,
      repo,
      ref: ref || null,
      isTag: sep === "@",
    };
  }

  throw new Error("无法识别的插件地址，请输入 owner/repo、GitHub 链接或 HTTPS ZIP 链接");
}

function canUseElectronNet() {
  return Boolean(electron?.net && typeof electron.net.request === "function" && electron.app?.isReady?.());
}

async function requestViaElectronNet(url, { headers = {}, destFile = null, maxBytes = MAX_JSON_BYTES } = {}) {
  await resolveSafeRemoteUrl(url, { allowProxyDnsFallback: true });
  return new Promise((resolve, reject) => {
    let settled = false;
    let redirects = 0;
    let receivedBytes = 0;
    let fileStream = null;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        if (fileStream) {
          fileStream.destroy();
          fs.rmSync(destFile, { force: true });
        }
        reject(err);
      } else {
        resolve(result);
      }
    };

    const req = electron.net.request({ method: "GET", url, redirect: "manual" });
    req.setHeader("User-Agent", "BiliLoader");
    for (const [key, value] of Object.entries(headers)) {
      req.setHeader(key, value);
    }

    const timer = setTimeout(() => {
      req.abort();
      finish(new Error("网络请求超时"));
    }, REQUEST_TIMEOUT_MS);

    req.on("redirect", (_statusCode, _method, redirectUrl) => {
      redirects += 1;
      if (redirects > MAX_REDIRECTS) {
        req.abort();
        finish(new Error("重定向次数过多"));
        return;
      }
      resolveSafeRemoteUrl(redirectUrl, { allowProxyDnsFallback: true })
        .then(() => {
          if (!settled) req.followRedirect();
        })
        .catch((err) => {
          if (!settled) {
            req.abort();
            finish(err);
          }
        });
    });

    req.on("response", (res) => {
      const statusCode = res.statusCode;
      const resHeaders = res.headers || {};
      if (statusCode < 200 || statusCode >= 300) {
        const chunks = [];
        res.on("data", (chunk) => {
          if (chunks.length < 8) chunks.push(chunk);
        });
        res.on("end", () => {
          finish(null, { statusCode, headers: resHeaders, buffer: Buffer.concat(chunks) });
        });
        res.on("error", (err) => finish(err));
        return;
      }

      if (destFile) {
        fileStream = fs.createWriteStream(destFile);
        fileStream.on("error", (err) => {
          req.abort();
          finish(err);
        });
        res.on("data", (chunk) => {
          receivedBytes += chunk.length;
          if (receivedBytes > maxBytes) {
            req.abort();
            finish(new Error(`文件大小超过限制（最大 ${Math.round(maxBytes / 1024 / 1024)}MB）`));
            return;
          }
          fileStream.write(chunk);
        });
        res.on("end", () => {
          fileStream.end(() => finish(null, { statusCode, headers: resHeaders, filePath: destFile }));
        });
        res.on("error", (err) => finish(err));
      } else {
        const chunks = [];
        res.on("data", (chunk) => {
          receivedBytes += chunk.length;
          if (receivedBytes > maxBytes) {
            req.abort();
            finish(new Error("响应内容过大"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          finish(null, { statusCode, headers: resHeaders, buffer: Buffer.concat(chunks) });
        });
        res.on("error", (err) => finish(err));
      }
    });

    req.on("error", (err) => finish(err));
    req.end();
  });
}

async function requestViaNode(url, { headers = {}, destFile = null, maxBytes = MAX_JSON_BYTES } = {}, redirects = 0) {
  if (redirects > MAX_REDIRECTS) {
    throw new Error("重定向次数过多");
  }
  const resolved = await resolveSafeRemoteUrl(url);

  return new Promise((resolve, reject) => {
    let settled = false;
    let receivedBytes = 0;
    let fileStream = null;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      if (err) {
        if (fileStream) {
          fileStream.destroy();
          fs.rmSync(destFile, { force: true });
        }
        reject(err);
      } else {
        resolve(result);
      }
    };

    const req = https.get(resolved.parsed, {
      headers: { "User-Agent": "BiliLoader", ...headers },
      timeout: REQUEST_TIMEOUT_MS,
      lookup: (_hostname, opts, cb) => {
        const callback = typeof opts === "function" ? opts : cb;
        if (opts && typeof opts === "object" && opts.all) {
          callback(null, [{ address: resolved.address, family: resolved.family }]);
          return;
        }
        callback(null, resolved.address, resolved.family);
      },
    }, (res) => {
      const statusCode = res.statusCode || 0;
      if (statusCode >= 300 && statusCode < 400 && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, resolved.parsed).toString();
        requestViaNode(nextUrl, { headers, destFile, maxBytes }, redirects + 1)
          .then((result) => finish(null, result))
          .catch((err) => finish(err));
        return;
      }

      if (statusCode < 200 || statusCode >= 300) {
        const chunks = [];
        res.on("data", (chunk) => {
          if (chunks.length < 8) chunks.push(chunk);
        });
        res.on("end", () => finish(null, { statusCode, headers: res.headers, buffer: Buffer.concat(chunks) }));
        res.on("error", (err) => finish(err));
        return;
      }

      if (destFile) {
        fileStream = fs.createWriteStream(destFile);
        fileStream.on("error", (err) => {
          req.destroy();
          finish(err);
        });
        res.on("data", (chunk) => {
          receivedBytes += chunk.length;
          if (receivedBytes > maxBytes) {
            req.destroy();
            finish(new Error(`文件大小超过限制（最大 ${Math.round(maxBytes / 1024 / 1024)}MB）`));
            return;
          }
          fileStream.write(chunk);
        });
        res.on("end", () => {
          fileStream.end(() => finish(null, { statusCode, headers: res.headers, filePath: destFile }));
        });
        res.on("error", (err) => finish(err));
      } else {
        const chunks = [];
        res.on("data", (chunk) => {
          receivedBytes += chunk.length;
          if (receivedBytes > maxBytes) {
            req.destroy();
            finish(new Error("响应内容过大"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => finish(null, { statusCode, headers: res.headers, buffer: Buffer.concat(chunks) }));
        res.on("error", (err) => finish(err));
      }
    });

    req.on("timeout", () => {
      req.destroy(new Error("网络请求超时"));
    });
    req.on("error", (err) => finish(err));
  });
}

function sendRequest(url, options) {
  if (canUseElectronNet()) {
    return requestViaElectronNet(url, options);
  }
  return requestViaNode(url, options);
}

async function fetchJson(url, headers = {}) {
  const res = await sendRequest(url, {
    headers: { Accept: "application/json", ...headers },
    maxBytes: MAX_JSON_BYTES,
  });
  return {
    statusCode: res.statusCode,
    headers: res.headers,
    data: res.buffer && res.buffer.length > 0 ? (() => {
      try {
        return JSON.parse(res.buffer.toString("utf-8"));
      } catch {
        return null;
      }
    })() : null,
  };
}

async function downloadFile(url, destFile) {
  const res = await sendRequest(url, { destFile, maxBytes: MAX_ZIP_BYTES });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`下载失败（HTTP ${res.statusCode}）`);
  }
  return destFile;
}

function pickReleaseZipAsset(assets) {
  if (!Array.isArray(assets) || assets.length === 0) return null;
  const zipAssets = assets.filter((asset) =>
    typeof asset?.name === "string"
    && asset.name.toLowerCase().endsWith(".zip")
    && typeof asset.browser_download_url === "string"
  );
  if (zipAssets.length === 0) return null;
  const nonSource = zipAssets.find((asset) => !/source/i.test(asset.name));
  return (nonSource || zipAssets[0]).browser_download_url;
}

function assertGithubResponseOk(res, context) {
  if (res.statusCode === 403) {
    const remaining = res.headers["x-ratelimit-remaining"];
    const remainingVal = Array.isArray(remaining) ? remaining[0] : remaining;
    if (remainingVal === "0") {
      throw new Error("GitHub API 请求频率超限，请稍后重试或直接使用 ZIP 下载链接安装");
    }
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    const message = res.data?.message ? `: ${res.data.message}` : "";
    throw new Error(`${context}失败（HTTP ${res.statusCode}${message}）`);
  }
}

async function resolveGithubDownload({ owner, repo, ref, isTag }) {
  const ghHeaders = { Accept: "application/vnd.github+json" };
  const repoUrl = `https://github.com/${owner}/${repo}`;

  if (!ref) {
    const releaseRes = await fetchJson(`https://api.github.com/repos/${owner}/${repo}/releases/latest`, ghHeaders);
    if (releaseRes.statusCode === 200 && releaseRes.data) {
      const assetUrl = pickReleaseZipAsset(releaseRes.data.assets);
      const downloadUrl = assetUrl || releaseRes.data.zipball_url;
      if (!downloadUrl) throw new Error("该 Release 缺少可下载的压缩包");
      return {
        downloadUrl,
        version: releaseRes.data.tag_name || null,
        releaseUrl: releaseRes.data.html_url || repoUrl,
        repoUrl,
        resolvedRef: releaseRes.data.tag_name || null,
      };
    }
    if (releaseRes.statusCode !== 404) {
      assertGithubResponseOk(releaseRes, "获取 GitHub Release");
    }

    const repoRes = await fetchJson(`https://api.github.com/repos/${owner}/${repo}`, ghHeaders);
    assertGithubResponseOk(repoRes, "获取 GitHub 仓库信息");
    const defaultBranch = repoRes.data?.default_branch || "main";
    return {
      downloadUrl: `https://api.github.com/repos/${owner}/${repo}/zipball/${encodeURIComponent(defaultBranch)}`,
      version: null,
      releaseUrl: repoUrl,
      repoUrl,
      resolvedRef: defaultBranch,
    };
  }

  if (isTag) {
    const tagRes = await fetchJson(
      `https://api.github.com/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(ref)}`,
      ghHeaders
    );
    if (tagRes.statusCode === 200 && tagRes.data) {
      const assetUrl = pickReleaseZipAsset(tagRes.data.assets);
      const downloadUrl = assetUrl || tagRes.data.zipball_url;
      if (!downloadUrl) throw new Error("该 Release 缺少可下载的压缩包");
      return {
        downloadUrl,
        version: tagRes.data.tag_name || ref,
        releaseUrl: tagRes.data.html_url || repoUrl,
        repoUrl,
        resolvedRef: tagRes.data.tag_name || ref,
      };
    }
    if (tagRes.statusCode !== 404) {
      assertGithubResponseOk(tagRes, "获取指定版本 Release");
    }
  }

  return {
    downloadUrl: `https://api.github.com/repos/${owner}/${repo}/zipball/${encodeURIComponent(ref)}`,
    version: null,
    releaseUrl: repoUrl,
    repoUrl,
    resolvedRef: ref,
  };
}

function extractZip(zipPath, destDir) {
  extractZipSafely(zipPath, destDir, {
    maxEntries: 3000,
    maxTotalBytes: MAX_EXTRACTED_PLUGIN_BYTES,
  });
}

function validateExtractedTree(rootDir, currentDir = rootDir) {
  validateDirectoryTree(rootDir, currentDir);
}

function locatePluginRoot(extractDir) {
  const rootManifest = path.join(extractDir, "manifest.json");
  if (fs.existsSync(rootManifest) && fs.statSync(rootManifest).isFile()) {
    return extractDir;
  }

  const entries = fs.readdirSync(extractDir, { withFileTypes: true })
    .filter((entry) => !IGNORED_TOP_ENTRIES.has(entry.name));
  if (entries.length === 1 && entries[0].isDirectory()) {
    const candidate = path.join(extractDir, entries[0].name);
    const nestedManifest = path.join(candidate, "manifest.json");
    if (fs.existsSync(nestedManifest) && fs.statSync(nestedManifest).isFile()) {
      return candidate;
    }
  }

  throw new Error("压缩包中未找到有效的 manifest.json");
}

function validatePluginManifest(pluginDir) {
  const manifest = getPluginManifest(pluginDir);
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("manifest.json 格式无效");
  }
  if (!isValidPluginId(manifest.id)) {
    throw new Error(`插件 ID 无效: ${manifest.id || "(空)"}`);
  }
  if (typeof manifest.name !== "string" || !manifest.name.trim()) {
    throw new Error("manifest.json 缺少有效的插件名称 (name)");
  }
  if (manifest.version !== undefined && typeof manifest.version !== "string") {
    throw new Error("manifest.json 中的 version 必须是字符串");
  }
  if (manifest.assets !== undefined && !resolveSafePluginSubpath(pluginDir, manifest.assets)) {
    throw new Error(`manifest.json 中的 assets 路径非法: ${manifest.assets}`);
  }

  const injects = manifest.injects;
  if (injects && typeof injects === "object") {
    for (const key of ["main", "preload", "renderer"]) {
      if (injects[key] !== undefined && !resolveSafePluginSubpath(pluginDir, injects[key])) {
        throw new Error(`manifest.json 中的 injects.${key} 路径非法`);
      }
    }
    for (const key of ["documentStart", "pageScripts"]) {
      if (injects[key] !== undefined) {
        if (!Array.isArray(injects[key])) {
          throw new Error(`manifest.json 中的 injects.${key} 必须是数组`);
        }
        for (const item of injects[key]) {
          if (!resolveSafePluginSubpath(pluginDir, item)) {
            throw new Error(`manifest.json 中的 injects.${key} 包含非法路径`);
          }
        }
      }
    }
  }

  return manifest;
}

function findUserPluginDirsById(pluginId) {
  const pluginsRoot = BiliLoader.path.plugins;
  if (!fs.existsSync(pluginsRoot)) return [];

  const matches = [];
  for (const entry of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const dirPath = path.join(pluginsRoot, entry.name);
    const manifest = getPluginManifest(dirPath);
    if (manifest?.id === pluginId) {
      matches.push(dirPath);
    }
  }
  return matches;
}

function installFromExtractedDir(pluginDir, manifest, sourceMeta) {
  const pluginsRoot = path.resolve(BiliLoader.path.plugins);
  fs.mkdirSync(pluginsRoot, { recursive: true });

  const targetDir = path.resolve(pluginsRoot, manifest.id);
  if (!isPathWithin(targetDir, pluginsRoot) || targetDir === pluginsRoot) {
    throw new Error(`目标安装路径非法: ${manifest.id}`);
  }

  const existingDirs = findUserPluginDirsById(manifest.id);
  if (fs.existsSync(targetDir) && !existingDirs.some((dir) => path.resolve(dir) === targetDir)) {
    throw new Error(`插件目录已被其他插件占用: ${manifest.id}`);
  }

  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const stagingDir = path.join(pluginsRoot, `.staging-${manifest.id}-${stamp}`);
  const backups = [];

  try {
    fs.cpSync(pluginDir, stagingDir, { recursive: true });
    if (sourceMeta) {
      fs.writeFileSync(
        path.join(stagingDir, SOURCE_META_FILE),
        JSON.stringify({ ...sourceMeta, installedAt: new Date().toISOString() }, null, 2),
        "utf-8"
      );
    }

    for (let idx = 0; idx < existingDirs.length; idx++) {
      const oldDir = existingDirs[idx];
      const backupDir = path.join(pluginsRoot, `.backup-${manifest.id}-${stamp}-${idx}`);
      fs.renameSync(oldDir, backupDir);
      backups.push({ original: oldDir, backup: backupDir });
    }

    fs.renameSync(stagingDir, targetDir);

    for (const { backup } of backups) {
      fs.rmSync(backup, { recursive: true, force: true });
    }
  } catch (error) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    for (const { original, backup } of backups) {
      if (fs.existsSync(backup) && !fs.existsSync(original)) {
        try {
          fs.renameSync(backup, original);
        } catch (rollbackErr) {
          log.error(`[BiliLoader] 插件 ${manifest.id} 回滚失败:`, rollbackErr);
        }
      }
    }
    throw error;
  }

  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version || "0.0.0",
    path: targetDir,
    updated: existingDirs.length > 0,
  };
}

function isSamePluginSource(existingSource, nextSource) {
  if (!existingSource || !nextSource) return false;
  if (existingSource.type === "github" && nextSource.type === "github") {
    return String(existingSource.owner || "").toLowerCase() === String(nextSource.owner || "").toLowerCase()
      && String(existingSource.repo || "").toLowerCase() === String(nextSource.repo || "").toLowerCase();
  }
  if (existingSource.type === "registry" && nextSource.type === "registry") {
    return existingSource.registryUrl === nextSource.registryUrl;
  }
  if (existingSource.downloadUrl && nextSource.downloadUrl) {
    return existingSource.downloadUrl === nextSource.downloadUrl;
  }
  return false;
}

function checkOverwriteConfirmation(manifest, sourceMeta, allowOverwrite) {
  if (allowOverwrite) return null;
  const scanned = scanAllPlugins();
  const existing = Object.hasOwn(scanned, manifest.id) ? scanned[manifest.id] : null;
  if (!existing) return null;

  if (existing.source === "builtin") {
    return {
      requiresConfirm: true,
      confirmReason: "override-builtin",
      confirmMessage: `安装包内的插件 ID「${manifest.id}」与内置插件「${existing.manifest.name || manifest.id}」相同，继续安装将覆盖内置插件，确认继续吗？`,
      id: manifest.id,
      name: manifest.name,
      version: manifest.version || "0.0.0",
    };
  }

  if (existing.source === "user" && !isSamePluginSource(existing.installSource, sourceMeta)) {
    return {
      requiresConfirm: true,
      confirmReason: "overwrite-existing",
      confirmMessage: `插件「${existing.manifest.name || manifest.id}」（${manifest.id}）已存在且安装来源不同，继续安装将覆盖现有插件，确认继续吗？`,
      id: manifest.id,
      name: manifest.name,
      version: manifest.version || "0.0.0",
    };
  }

  return null;
}

function installPluginZipFile(zipPath, sourceMeta, options = {}) {
  const expectedId = typeof options.expectedId === "string" && options.expectedId.trim()
    ? options.expectedId.trim()
    : null;
  const allowOverwrite = Boolean(options.allowOverwrite);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bililoader-plugin-"));
  try {
    let actualZipPath = zipPath;
    if (!zipPath.toLowerCase().endsWith(".zip")) {
      actualZipPath = path.join(tempRoot, "plugin.zip");
      fs.copyFileSync(zipPath, actualZipPath);
    }
    const extractDir = path.join(tempRoot, "extracted");
    fs.mkdirSync(extractDir, { recursive: true });
    extractZip(actualZipPath, extractDir);
    validateExtractedTree(extractDir);
    const pluginDir = locatePluginRoot(extractDir);
    const manifest = validatePluginManifest(pluginDir);
    if (expectedId && manifest.id !== expectedId) {
      throw new Error(`插件包内声明的 ID（${manifest.id}）与预期 ID（${expectedId}）不一致，已拒绝安装`);
    }
    const confirmNeeded = checkOverwriteConfirmation(manifest, sourceMeta, allowOverwrite);
    if (confirmNeeded) {
      return confirmNeeded;
    }
    return installFromExtractedDir(pluginDir, manifest, sourceMeta);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function broadcastGlobalConfig(config) {
  if (!electron?.webContents?.getAllWebContents) return;
  for (const wc of electron.webContents.getAllWebContents()) {
    if (!wc.isDestroyed() && isTrustedAppUrl(wc.mainFrame?.url || wc.getURL())) {
      wc.send("BiliLoader.configChanged", "", config);
    }
  }
}

function updateDisabledPlugins(updater) {
  const globalConfig = BiliLoader.api.readConfig();
  const current = Array.isArray(globalConfig.disabledPlugins) ? globalConfig.disabledPlugins : [];
  const nextDisabled = updater(new Set(current));
  const nextConfig = {
    ...globalConfig,
    disabledPlugins: Array.from(nextDisabled),
  };
  if (!BiliLoader.api.writeConfig("", nextConfig)) {
    throw new Error("保存插件配置失败");
  }
  broadcastGlobalConfig(nextConfig);
  return nextConfig;
}

function getUpdatableSourceInfo(plugin) {
  const installSource = plugin.installSource;
  if (installSource?.type === "github" && installSource.owner && installSource.repo) {
    return {
      type: "github",
      owner: installSource.owner,
      repo: installSource.repo,
      ref: installSource.pinnedRef || null,
    };
  }
  if (installSource?.type === "registry" && installSource.registryUrl) {
    return {
      type: "registry",
      registryUrl: installSource.registryUrl,
      id: plugin.manifest.id,
    };
  }
  if (installSource?.github?.owner && installSource?.github?.repo) {
    return {
      type: "github",
      owner: installSource.github.owner,
      repo: installSource.github.repo,
      ref: null,
    };
  }
  const repoRaw = normalizeRepository(plugin.manifest?.repository);
  if (repoRaw) {
    try {
      const parsed = parsePluginSource(repoRaw);
      if (parsed.type === "github") {
        return { type: "github", owner: parsed.owner, repo: parsed.repo, ref: null };
      }
    } catch {
      return null;
    }
  }
  return null;
}

function listPlugins() {
  const globalConfig = BiliLoader.api.readConfig();
  const globalEnabled = Boolean(globalConfig?.enabled);
  const disabledSet = new Set(Array.isArray(globalConfig?.disabledPlugins) ? globalConfig.disabledPlugins : []);
  const scanned = scanAllPlugins();
  const loadedPlugins = BiliLoader.plugins || {};
  const pluginErrors = BiliLoader.pluginErrors || {};

  const items = [];
  const seenIds = new Set();

  for (const [id, plugin] of Object.entries(scanned)) {
    seenIds.add(id);
    const loaded = Object.hasOwn(loadedPlugins, id) ? loadedPlugins[id] : null;
    const enabled = !disabledSet.has(id);
    const version = plugin.manifest.version || "0.0.0";
    const loadedVersion = loaded?.manifest?.version || null;
    const shouldBeLoaded = globalEnabled && enabled;
    const pendingRestart = Boolean(
      (shouldBeLoaded !== Boolean(loaded))
      || (loaded && (loadedVersion !== version || path.resolve(loaded.path.plugin) !== path.resolve(plugin.path.plugin)))
    );

    const deps = Array.isArray(plugin.manifest.dependencies) ? plugin.manifest.dependencies : [];
    const missingDependencies = deps.filter((depId) => !Object.hasOwn(scanned, depId) || disabledSet.has(depId));

    items.push({
      id,
      name: plugin.manifest.name || id,
      version,
      description: plugin.manifest.description || "",
      author: normalizeAuthor(plugin.manifest.author),
      homepage: typeof plugin.manifest.homepage === "string" && isSafeExternalUrl(plugin.manifest.homepage)
        ? plugin.manifest.homepage.trim()
        : null,
      repository: normalizeRepository(plugin.manifest.repository),
      dependencies: deps,
      missingDependencies,
      source: plugin.source,
      overridesBuiltin: Boolean(plugin.overridesBuiltin),
      installSource: plugin.installSource || null,
      canCheckUpdate: plugin.source === "user" && Boolean(getUpdatableSourceInfo(plugin)),
      path: plugin.path.plugin,
      enabled,
      loaded: Boolean(loaded),
      loadedVersion,
      pendingRestart,
      uninstalled: false,
      error: Object.hasOwn(pluginErrors, id) ? pluginErrors[id] : null,
    });
  }

  for (const [id, loaded] of Object.entries(loadedPlugins)) {
    if (seenIds.has(id)) continue;
    items.push({
      id,
      name: loaded.manifest?.name || id,
      version: loaded.manifest?.version || "0.0.0",
      description: loaded.manifest?.description || "",
      author: normalizeAuthor(loaded.manifest?.author),
      homepage: typeof loaded.manifest?.homepage === "string" && isSafeExternalUrl(loaded.manifest.homepage)
        ? loaded.manifest.homepage.trim()
        : null,
      repository: normalizeRepository(loaded.manifest?.repository),
      dependencies: [],
      missingDependencies: [],
      source: "user",
      overridesBuiltin: false,
      installSource: null,
      canCheckUpdate: false,
      path: loaded.path?.plugin || null,
      enabled: false,
      loaded: true,
      loadedVersion: loaded.manifest?.version || "0.0.0",
      pendingRestart: true,
      uninstalled: true,
      error: pluginErrors[id] || null,
    });
  }

  items.sort((left, right) => {
    if (left.uninstalled !== right.uninstalled) return left.uninstalled ? -1 : 1;
    if (left.source !== right.source) return left.source === "user" ? -1 : 1;
    return left.name.localeCompare(right.name, "zh-Hans-CN");
  });

  return {
    globalEnabled,
    plugins: items,
  };
}

function setPluginEnabled(pluginId, enabled) {
  if (!isValidPluginId(pluginId)) {
    throw new Error(`无效的插件 ID: ${pluginId}`);
  }
  const scanned = scanAllPlugins();
  if (!Object.hasOwn(scanned, pluginId)) {
    throw new Error(`找不到插件: ${pluginId}`);
  }

  updateDisabledPlugins((set) => {
    if (enabled) set.delete(pluginId);
    else set.add(pluginId);
    return set;
  });

  return listPlugins();
}

async function installPluginFromRemote(input, options = {}) {
  const parsed = parsePluginSource(input);
  const expectedId = options?.expectedId
    || (input && typeof input === "object" ? (input.expectedId || input.id || null) : null);
  const allowOverwrite = Boolean(
    options?.allowOverwrite || (input && typeof input === "object" && input.allowOverwrite)
  );
  let downloadUrl;
  let sourceMeta;

  if (parsed.type === "github") {
    const resolved = await resolveGithubDownload(parsed);
    downloadUrl = resolved.downloadUrl;
    sourceMeta = {
      type: "github",
      owner: parsed.owner,
      repo: parsed.repo,
      pinnedRef: parsed.ref || null,
      resolvedRef: resolved.resolvedRef,
      repoUrl: resolved.repoUrl,
      releaseUrl: resolved.releaseUrl,
      downloadUrl,
    };
  } else {
    downloadUrl = parsed.url;
    sourceMeta = parsed.registryUrl
      ? {
          type: "registry",
          registryUrl: parsed.registryUrl,
          downloadUrl,
          github: parsed.github || null,
        }
      : {
          type: "zip",
          downloadUrl,
          github: parsed.github || null,
        };
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bililoader-download-"));
  try {
    const zipPath = path.join(tempDir, "plugin.zip");
    log.info(`[BiliLoader] 下载插件: ${downloadUrl}`);
    await downloadFile(downloadUrl, zipPath);
    const result = installPluginZipFile(zipPath, sourceMeta, { expectedId, allowOverwrite });
    if (!result.requiresConfirm) {
      log.info(`[BiliLoader] 插件安装完成: ${result.id}@${result.version}`);
    }
    return result;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function installPluginFromLocal() {
  const focused = electron.BrowserWindow?.getFocusedWindow?.() || undefined;
  const picked = await electron.dialog.showOpenDialog(focused, {
    title: "选择插件压缩包",
    properties: ["openFile"],
    filters: [{ name: "ZIP 插件包", extensions: ["zip"] }],
  });
  if (picked.canceled || !picked.filePaths?.length) {
    return { canceled: true };
  }
  const targetZip = picked.filePaths[0];

  if (!fs.existsSync(targetZip) || !fs.statSync(targetZip).isFile()) {
    throw new Error("选择的插件文件不存在");
  }

  const sourceMeta = {
    type: "local",
    fileName: path.basename(targetZip),
  };
  let result = installPluginZipFile(targetZip, sourceMeta, { allowOverwrite: false });
  if (result.requiresConfirm) {
    const focused = electron.BrowserWindow?.getFocusedWindow?.() || undefined;
    const choice = await electron.dialog.showMessageBox(focused, {
      type: "warning",
      title: "覆盖插件确认",
      message: result.confirmMessage,
      buttons: ["取消", "继续安装"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (choice.response !== 1) {
      return { canceled: true };
    }
    result = installPluginZipFile(targetZip, sourceMeta, { allowOverwrite: true });
  }
  log.info(`[BiliLoader] 本地插件安装完成: ${result.id}@${result.version}`);
  return { canceled: false, ...result };
}

function uninstallPlugin(pluginId, { removeData = false } = {}) {
  if (!isValidPluginId(pluginId)) {
    throw new Error(`无效的插件 ID: ${pluginId}`);
  }
  const userDirs = findUserPluginDirsById(pluginId);
  if (userDirs.length === 0) {
    throw new Error("该插件不是用户安装的插件，无法卸载");
  }

  const pluginsRoot = path.resolve(BiliLoader.path.plugins);
  for (const dirPath of userDirs) {
    const resolved = path.resolve(dirPath);
    if (!isPathWithin(resolved, pluginsRoot) || resolved === pluginsRoot) {
      throw new Error(`拒绝删除非插件目录路径: ${dirPath}`);
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  }

  if (removeData) {
    const dataRoot = path.resolve(BiliLoader.path.data);
    const pluginDataDir = path.resolve(dataRoot, pluginId);
    if (isPathWithin(pluginDataDir, dataRoot) && pluginDataDir !== dataRoot && fs.existsSync(pluginDataDir)) {
      fs.rmSync(pluginDataDir, { recursive: true, force: true });
    }
  }

  const remaining = scanAllPlugins();
  const restoredBuiltin = Boolean(Object.hasOwn(remaining, pluginId) && remaining[pluginId].source === "builtin");
  if (!restoredBuiltin) {
    updateDisabledPlugins((set) => {
      set.delete(pluginId);
      return set;
    });
  }

  log.info(`[BiliLoader] 已卸载插件: ${pluginId}`);
  return {
    id: pluginId,
    restoredBuiltin,
    pendingRestart: Boolean(BiliLoader.plugins && Object.hasOwn(BiliLoader.plugins, pluginId)),
  };
}

function normalizeRegistryPlugin(raw, registryUrl) {
  if (!raw || typeof raw !== "object") return null;
  const downloadUrl = typeof raw.downloadUrl === "string" && raw.downloadUrl.trim()
    ? raw.downloadUrl.trim()
    : (typeof raw.zipUrl === "string" && raw.zipUrl.trim() ? raw.zipUrl.trim() : null);
  const repository = normalizeRepository(raw.repository);
  const url = typeof raw.url === "string" && raw.url.trim() ? raw.url.trim() : null;
  if (!downloadUrl && !repository && !url) return null;

  const id = typeof raw.id === "string" && isValidPluginId(raw.id.trim()) ? raw.id.trim() : null;
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id;
  if (!name) return null;

  return {
    id,
    name,
    version: typeof raw.version === "string" ? raw.version.trim() : "",
    description: typeof raw.description === "string" ? raw.description.trim() : "",
    author: normalizeAuthor(raw.author),
    homepage: typeof raw.homepage === "string" && isSafeExternalUrl(raw.homepage)
      ? raw.homepage.trim()
      : null,
    repository,
    downloadUrl: downloadUrl || url || null,
    tags: Array.isArray(raw.tags) ? raw.tags.filter((tag) => typeof tag === "string" && tag.trim()) : [],
    registryUrl,
  };
}

async function fetchPluginRegistry(registryUrl) {
  const trimmed = String(registryUrl || "").trim();
  const parsed = validateRemoteUrl(trimmed);
  const res = await fetchJson(parsed.toString());
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`插件源请求失败（HTTP ${res.statusCode}）`);
  }
  if (!res.data || typeof res.data !== "object") {
    throw new Error("插件源返回的不是有效的 JSON 数据");
  }

  const rawList = Array.isArray(res.data)
    ? res.data
    : (Array.isArray(res.data.plugins) ? res.data.plugins : null);
  if (!rawList) {
    throw new Error("插件源 JSON 缺少 plugins 数组");
  }

  const plugins = rawList
    .map((entry) => normalizeRegistryPlugin(entry, parsed.toString()))
    .filter(Boolean);

  return {
    url: parsed.toString(),
    name: typeof res.data.name === "string" && res.data.name.trim() ? res.data.name.trim() : parsed.hostname,
    description: typeof res.data.description === "string" ? res.data.description.trim() : "",
    plugins,
  };
}

async function checkSinglePluginUpdate(plugin, registryCache) {
  const id = plugin.manifest.id;
  const currentVersion = plugin.manifest.version || "0.0.0";
  const sourceInfo = getUpdatableSourceInfo(plugin);
  if (!sourceInfo) {
    return { id, currentVersion, hasUpdate: false, skipped: true };
  }

  if (sourceInfo.type === "github") {
    const resolved = await resolveGithubDownload({
      owner: sourceInfo.owner,
      repo: sourceInfo.repo,
      ref: null,
      isTag: false,
    });
    if (!resolved.version) {
      return {
        id,
        currentVersion,
        latestVersion: null,
        hasUpdate: false,
        downloadUrl: resolved.downloadUrl,
        releaseUrl: resolved.releaseUrl,
        source: `${sourceInfo.owner}/${sourceInfo.repo}`,
      };
    }
    return {
      id,
      currentVersion,
      latestVersion: resolved.version,
      hasUpdate: compareVersions(currentVersion, resolved.version) > 0,
      downloadUrl: resolved.downloadUrl,
      releaseUrl: resolved.releaseUrl,
      source: `${sourceInfo.owner}/${sourceInfo.repo}`,
    };
  }

  if (sourceInfo.type === "registry") {
    let registry = registryCache.get(sourceInfo.registryUrl);
    if (!registry) {
      registry = await fetchPluginRegistry(sourceInfo.registryUrl);
      registryCache.set(sourceInfo.registryUrl, registry);
    }
    const matched = registry.plugins.find((item) => item.id === id);
    if (!matched) {
      return { id, currentVersion, hasUpdate: false, error: "插件源中未找到该插件" };
    }
    const latestVersion = matched.version || null;
    return {
      id,
      currentVersion,
      latestVersion,
      hasUpdate: Boolean(latestVersion && compareVersions(currentVersion, latestVersion) > 0),
      downloadUrl: matched.downloadUrl,
      repository: matched.repository,
      registryUrl: sourceInfo.registryUrl,
      source: matched,
    };
  }

  return { id, currentVersion, hasUpdate: false, skipped: true };
}

async function checkPluginUpdate(pluginId = null) {
  const scanned = scanAllPlugins();
  const targets = pluginId
    ? (scanned[pluginId] ? [scanned[pluginId]] : [])
    : Object.values(scanned).filter((plugin) => plugin.source === "user" && getUpdatableSourceInfo(plugin));

  if (pluginId && targets.length === 0) {
    throw new Error(`找不到插件: ${pluginId}`);
  }

  const registryCache = new Map();
  const settled = await Promise.allSettled(
    targets.map((plugin) => checkSinglePluginUpdate(plugin, registryCache))
  );

  const results = {};
  for (let idx = 0; idx < targets.length; idx++) {
    const id = targets[idx].manifest.id;
    const outcome = settled[idx];
    if (outcome.status === "fulfilled") {
      results[id] = outcome.value;
    } else {
      results[id] = {
        id,
        currentVersion: targets[idx].manifest.version || "0.0.0",
        hasUpdate: false,
        error: outcome.reason?.message || String(outcome.reason),
      };
    }
  }

  return pluginId ? results[pluginId] : results;
}

async function openPluginFolder(pluginId = null) {
  let targetDir = BiliLoader.path.plugins;
  if (pluginId) {
    const scanned = scanAllPlugins();
    const plugin = Object.hasOwn(scanned, pluginId) ? scanned[pluginId] : null;
    if (!plugin) {
      throw new Error(`找不到插件: ${pluginId}`);
    }
    targetDir = plugin.path.plugin;
  } else {
    fs.mkdirSync(targetDir, { recursive: true });
  }
  const errMsg = await electron.shell.openPath(targetDir);
  if (errMsg) {
    throw new Error(`打开目录失败: ${errMsg}`);
  }
  return true;
}

module.exports = {
  isBlockedIp,
  validateRemoteUrl,
  resolveSafeRemoteUrl,
  compareVersions,
  parsePluginSource,
  listPlugins,
  setPluginEnabled,
  installPluginFromRemote,
  installPluginFromLocal,
  uninstallPlugin,
  checkPluginUpdate,
  fetchPluginRegistry,
  openPluginFolder,
};
