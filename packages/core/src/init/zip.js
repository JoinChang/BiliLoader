const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { isPathWithin } = require("./security.js");

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;

const UNIX_S_IFMT = 0o170000;
const UNIX_S_IFREG = 0o100000;
const UNIX_S_IFDIR = 0o040000;
const UNIX_S_IFLNK = 0o120000;

const DEFAULT_MAX_ENTRIES = 5000;
const DEFAULT_MAX_TOTAL_BYTES = 256 * 1024 * 1024;

function findEndOfCentralDirectory(buf) {
  const minOffset = Math.max(0, buf.length - 22 - 0xffff);
  for (let pos = buf.length - 22; pos >= minOffset; pos -= 1) {
    if (buf.readUInt32LE(pos) !== EOCD_SIG) continue;
    const commentLen = buf.readUInt16LE(pos + 20);
    if (pos + 22 + commentLen === buf.length) {
      return pos;
    }
  }
  throw new Error("无效的 ZIP 压缩包：未找到中央目录结束标记");
}

function parseZip64Extra(extraBuf, needUncomp, needComp, needOffset) {
  let pos = 0;
  const out = {};
  while (pos + 4 <= extraBuf.length) {
    const headerId = extraBuf.readUInt16LE(pos);
    const dataSize = extraBuf.readUInt16LE(pos + 2);
    pos += 4;
    if (pos + dataSize > extraBuf.length) break;
    if (headerId === 0x0001) {
      let cursor = pos;
      if (needUncomp && cursor + 8 <= pos + dataSize) {
        out.uncompressedSize = Number(extraBuf.readBigUInt64LE(cursor));
        cursor += 8;
      }
      if (needComp && cursor + 8 <= pos + dataSize) {
        out.compressedSize = Number(extraBuf.readBigUInt64LE(cursor));
        cursor += 8;
      }
      if (needOffset && cursor + 8 <= pos + dataSize) {
        out.localHeaderOffset = Number(extraBuf.readBigUInt64LE(cursor));
      }
      break;
    }
    pos += dataSize;
  }
  return out;
}

function validateEntryPath(rawName, destRoot) {
  if (!rawName || rawName.includes("\0")) {
    throw new Error("压缩包包含空路径或非法空字节");
  }
  if (rawName.startsWith("/") || rawName.startsWith("\\") || /^[A-Za-z]:/.test(rawName)) {
    throw new Error(`压缩包包含绝对路径条目: ${rawName}`);
  }
  const isDir = rawName.endsWith("/") || rawName.endsWith("\\");
  const segments = rawName.split(/[\\/]+/).filter(Boolean);
  if (segments.length === 0) {
    throw new Error(`压缩包包含无效路径条目: ${rawName}`);
  }
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      throw new Error(`压缩包包含非法相对路径条目: ${rawName}`);
    }
  }
  const targetPath = path.resolve(destRoot, ...segments);
  if (!isPathWithin(targetPath, destRoot) || targetPath === destRoot) {
    throw new Error(`压缩包条目越界: ${rawName}`);
  }
  return { targetPath, isDir };
}

function parseCentralDirectory(buf, destRoot, { maxEntries, maxTotalBytes }) {
  const eocdPos = findEndOfCentralDirectory(buf);
  let entryCount = buf.readUInt16LE(eocdPos + 10);
  let cdSize = buf.readUInt32LE(eocdPos + 12);
  let cdOffset = buf.readUInt32LE(eocdPos + 16);

  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locatorPos = eocdPos - 20;
    if (locatorPos < 0 || buf.readUInt32LE(locatorPos) !== ZIP64_LOCATOR_SIG) {
      throw new Error("无效的 ZIP64 目录结构");
    }
    const zip64EocdPos = Number(buf.readBigUInt64LE(locatorPos + 8));
    if (zip64EocdPos < 0 || zip64EocdPos + 56 > buf.length || buf.readUInt32LE(zip64EocdPos) !== ZIP64_EOCD_SIG) {
      throw new Error("无效的 ZIP64 结束记录");
    }
    entryCount = Number(buf.readBigUInt64LE(zip64EocdPos + 32));
    cdSize = Number(buf.readBigUInt64LE(zip64EocdPos + 40));
    cdOffset = Number(buf.readBigUInt64LE(zip64EocdPos + 48));
  }

  if (entryCount > maxEntries) {
    throw new Error(`压缩包文件数量超过限制（最多 ${maxEntries} 项）`);
  }
  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > buf.length) {
    throw new Error("无效的 ZIP 中央目录偏移");
  }

  const entries = [];
  let offset = cdOffset;
  let declaredTotalBytes = 0;

  for (let i = 0; i < entryCount; i += 1) {
    if (offset + 46 > cdOffset + cdSize || buf.readUInt32LE(offset) !== CD_SIG) {
      throw new Error("无效的 ZIP 中央目录条目");
    }
    const versionMadeBy = buf.readUInt16LE(offset + 4);
    const flags = buf.readUInt16LE(offset + 8);
    const method = buf.readUInt16LE(offset + 10);
    let compressedSize = buf.readUInt32LE(offset + 20);
    let uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const externalAttrs = buf.readUInt32LE(offset + 38);
    let localHeaderOffset = buf.readUInt32LE(offset + 42);

    const headerEnd = offset + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > cdOffset + cdSize) {
      throw new Error("ZIP 中央目录条目长度越界");
    }

    const rawName = buf.toString("utf8", offset + 46, offset + 46 + nameLen);
    const extraBuf = buf.subarray(offset + 46 + nameLen, offset + 46 + nameLen + extraLen);
    offset = headerEnd;

    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      const z64 = parseZip64Extra(
        extraBuf,
        uncompressedSize === 0xffffffff,
        compressedSize === 0xffffffff,
        localHeaderOffset === 0xffffffff
      );
      if (z64.uncompressedSize !== undefined) uncompressedSize = z64.uncompressedSize;
      if (z64.compressedSize !== undefined) compressedSize = z64.compressedSize;
      if (z64.localHeaderOffset !== undefined) localHeaderOffset = z64.localHeaderOffset;
    }

    if (flags & 0x0001) {
      throw new Error(`不支持加密的 ZIP 条目: ${rawName}`);
    }

    const hostOs = versionMadeBy >> 8;
    const unixMode = (externalAttrs >>> 16) & 0xffff;
    const unixType = unixMode & UNIX_S_IFMT;
    if (hostOs === 3) {
      if (unixType === UNIX_S_IFLNK) {
        throw new Error(`压缩包包含不允许的符号链接: ${rawName}`);
      }
      if (unixType !== 0 && unixType !== UNIX_S_IFREG && unixType !== UNIX_S_IFDIR) {
        throw new Error(`压缩包包含不允许的特殊文件类型: ${rawName}`);
      }
    }

    const { targetPath, isDir: nameIsDir } = validateEntryPath(rawName, destRoot);
    const isDir = nameIsDir || (hostOs === 3 && unixType === UNIX_S_IFDIR);

    if (!isDir && method !== 0 && method !== 8) {
      throw new Error(`压缩包包含不支持的压缩方式 (${method}): ${rawName}`);
    }

    declaredTotalBytes += uncompressedSize;
    if (declaredTotalBytes > maxTotalBytes) {
      throw new Error(`压缩包解压后体积超过限制（最大 ${Math.round(maxTotalBytes / 1024 / 1024)}MB）`);
    }

    entries.push({
      rawName,
      targetPath,
      isDir,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      executable: hostOs === 3 && !isDir && Boolean(unixMode & 0o111),
    });
  }

  return entries;
}

function extractZipSafely(zipPath, destDir, options = {}) {
  const maxEntries = options.maxEntries || DEFAULT_MAX_ENTRIES;
  const maxTotalBytes = options.maxTotalBytes || DEFAULT_MAX_TOTAL_BYTES;

  const destRoot = path.resolve(destDir);
  fs.mkdirSync(destRoot, { recursive: true });
  const buf = fs.readFileSync(zipPath);

  // 第一阶段：完整预检所有中央目录条目，任何非法条目都会在写入磁盘前中止。
  const entries = parseCentralDirectory(buf, destRoot, { maxEntries, maxTotalBytes });

  // 第二阶段：逐条目安全写出，实时强制累计解压字节数上限（防伪造头部的 Zip Bomb）。
  let extractedBytes = 0;
  for (const entry of entries) {
    if (entry.isDir) {
      fs.mkdirSync(entry.targetPath, { recursive: true });
      continue;
    }

    const lfh = entry.localHeaderOffset;
    if (lfh < 0 || lfh + 30 > buf.length || buf.readUInt32LE(lfh) !== LFH_SIG) {
      throw new Error(`无效的 ZIP 本地文件头: ${entry.rawName}`);
    }
    const lfhNameLen = buf.readUInt16LE(lfh + 26);
    const lfhExtraLen = buf.readUInt16LE(lfh + 28);
    const dataStart = lfh + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataStart < 0 || dataEnd > buf.length) {
      throw new Error(`ZIP 条目数据越界: ${entry.rawName}`);
    }

    const remainingBytes = maxTotalBytes - extractedBytes;
    const compressed = buf.subarray(dataStart, dataEnd);
    let content;
    if (entry.method === 0) {
      if (compressed.length > remainingBytes) {
        throw new Error(`压缩包解压后体积超过限制（最大 ${Math.round(maxTotalBytes / 1024 / 1024)}MB）`);
      }
      content = compressed;
    } else {
      try {
        content = zlib.inflateRawSync(compressed, { maxOutputLength: remainingBytes });
      } catch (err) {
        if (err && err.code === "ERR_BUFFER_TOO_LARGE") {
          throw new Error(`压缩包解压后体积超过限制（最大 ${Math.round(maxTotalBytes / 1024 / 1024)}MB）`);
        }
        throw new Error(`解压 ZIP 条目失败 (${entry.rawName}): ${err.message}`);
      }
    }

    extractedBytes += content.length;
    if (extractedBytes > maxTotalBytes) {
      throw new Error(`压缩包解压后体积超过限制（最大 ${Math.round(maxTotalBytes / 1024 / 1024)}MB）`);
    }

    fs.mkdirSync(path.dirname(entry.targetPath), { recursive: true });
    fs.writeFileSync(entry.targetPath, content);
    if (process.platform !== "win32" && entry.executable) {
      fs.chmodSync(entry.targetPath, 0o755);
    }
  }
}

function validateDirectoryTree(rootDir, currentDir = rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const realRoot = fs.realpathSync(resolvedRoot);
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const entryPath = path.resolve(currentDir, entry.name);
    if (!isPathWithin(entryPath, resolvedRoot)) {
      throw new Error(`目录包含非法路径: ${entryPath}`);
    }
    const stat = fs.lstatSync(entryPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`目录包含不允许的符号链接: ${entryPath}`);
    }
    const realEntry = fs.realpathSync(entryPath);
    if (!isPathWithin(realEntry, realRoot)) {
      throw new Error(`目录真实路径越界: ${entryPath}`);
    }
    if (stat.isDirectory()) {
      validateDirectoryTree(rootDir, entryPath);
    }
  }
}

module.exports = {
  extractZipSafely,
  validateDirectoryTree,
};
