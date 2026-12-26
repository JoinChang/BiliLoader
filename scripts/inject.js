const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");

const CORE_DIR = path.resolve(__dirname, "../packages/core");
const marker = "// BiliLoader Bootstrap Loader";

function bootstrap() {
  return Buffer.from([
    marker,
    `const BILILOADER_CORE = ${JSON.stringify(CORE_DIR.replace(/\\/g, "/"))};`,
    "try {",
    '    require(require("path").join(BILILOADER_CORE, "src", "entry.js"));',
    "} catch (e) {",
    '    console.error("[BiliLoader] 加载失败:", e.message);',
    '    require(require("path").join(process.resourcesPath, "app.asar", "_index.js"));',
    "}",
    "",
  ].join("\n"));
}

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function headerHash(archive) {
  return sha256(archive.subarray(16, 16 + archive.readUInt32LE(12)));
}

// ASAR 由两个 Chromium Pickle 头和文件数据组成。仅追加入口，保留所有原文件偏移和 unpacked 布局。
function encodeHeader(header) {
  const json = Buffer.from(JSON.stringify(header));
  const result = Buffer.alloc(16 + Math.ceil(json.length / 4) * 4);
  result.writeUInt32LE(4, 0);
  result.writeUInt32LE(result.length - 8, 4);
  result.writeUInt32LE(result.length - 12, 8);
  result.writeUInt32LE(json.length, 12);
  json.copy(result, 16);
  return result;
}

function readArchive(archive) {
  fs.accessSync(path.join(CORE_DIR, "src", "entry.js"), fs.constants.R_OK);
  const original = fs.readFileSync(archive);
  const offset = 8 + original.readUInt32LE(4);
  if (original.readUInt32LE(0) !== 4 || offset > original.length || original.readUInt32LE(12) > offset - 16) {
    throw new Error("客户端 app.asar 文件头无效");
  }
  const header = JSON.parse(original.toString("utf8", 16, 16 + original.readUInt32LE(12)));
  const { files } = header;
  const data = original.subarray(offset);

  function readEntry(name) {
    const entry = files[name];
    const start = Number(entry?.offset);
    if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(entry.size)
      || entry.size <= 0 || start + entry.size > data.length) {
      throw new Error(`客户端 app.asar 中的 ${name} 无效`);
    }
    return data.subarray(start, start + entry.size);
  }

  const pkg = JSON.parse(readEntry("package.json").toString());
  if (pkg.name !== "bilibili" || !pkg.version || (pkg.main && pkg.main !== "index.js")) {
    throw new Error("无法识别哔哩哔哩客户端入口");
  }
  if (!files.node_modules?.files.ajv?.files["package.json"]) {
    throw new Error("客户端缺少校验插件清单所需的 ajv");
  }
  const index = readEntry("index.js");
  const injected = index.toString("utf8", 0, marker.length) === marker;
  if (injected !== !!files["_index.js"]) throw new Error("客户端入口与 BiliLoader 备份不匹配");
  if (injected) readEntry("_index.js");
  return { original, header, data, index, injected, version: pkg.version };
}

function inject(resources, expectedVersion) {
  const archive = path.join(resources, "app.asar");
  const checksum = path.join(resources, "app-asar.sha256");
  const client = readArchive(archive);
  const { original, header, index, injected, version } = client;
  const { files } = header;
  let data = client.data;
  if (expectedVersion && version !== expectedVersion) {
    throw new Error(`安装版本不符，预期 ${expectedVersion}，实际 ${version}`);
  }
  if (!files.node_modules?.files["electron-log"]?.files["package.json"]) {
    throw new Error("客户端缺少 BiliLoader 所需的 electron-log");
  }
  const hasChecksum = fs.existsSync(checksum);
  if (hasChecksum && fs.readFileSync(checksum, "utf8").trim() !== sha256(original)) {
    throw new Error("客户端 app.asar 校验失败");
  }
  const loader = bootstrap();
  if (injected) {
    if (index.equals(loader)) return { version, headerHash: headerHash(original) };
    // 旧安装脚本可能把入口放在包中间，只有末尾的入口可以直接截去。
    if (index.byteOffset + index.length === data.byteOffset + data.length) {
      data = data.subarray(0, data.length - index.length);
    }
  } else {
    files["_index.js"] = files["index.js"];
  }

  const hash = sha256(loader);
  files["index.js"] = {
    offset: String(data.length), size: loader.length,
    integrity: { algorithm: "SHA256", hash, blockSize: 4194304, blocks: [hash] },
  };
  const encoded = encodeHeader(header);
  const patched = Buffer.concat([encoded, data, loader]);
  const temp = fs.mkdtempSync(path.join(resources, "bililoader-"));
  const staged = path.join(temp, "app.asar");
  const saved = path.join(temp, "original");
  try {
    fs.writeFileSync(staged, patched);
    // 每次全量升级都从本次安装的原包创建备份，不能用上个版本的备份覆盖新版。
    fs.writeFileSync(saved, original);
    if (!injected) fs.renameSync(saved, archive + ".original");
    if (hasChecksum) fs.writeFileSync(path.join(temp, "sha256"), sha256(patched) + "\n");
    fs.renameSync(staged, archive);
    if (hasChecksum) {
      try {
        fs.renameSync(path.join(temp, "sha256"), checksum);
      } catch (error) {
        fs.copyFileSync(injected ? saved : archive + ".original", archive);
        throw error;
      }
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return { version, headerHash: headerHash(encoded) };
}

module.exports = { inject, readArchive, CORE_DIR };

if (require.main === module) {
  console.log(inject(path.join(path.dirname(process.execPath), "resources"), process.argv[2]).version);
}
