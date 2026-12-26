#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const VERSION_FILES = [
  "package.json",
  "packages/core/package.json",
  "plugins/bililoader-extension/manifest.json",
];
const SYNTAX_CHECK_DIRS = [
  "packages/core/src",
  "plugins",
  "scripts",
];
const RELEASE_SCRIPTS = [
  "inject.js",
  "install.js",
  "install-linux.js",
  "install-mac.js",
  "setup.ps1",
  "update-client.ps1",
  "linux",
];
const IGNORED_COPY_NAMES = new Set([
  "node_modules",
  "package-lock.json",
  ".DS_Store",
  "Thumbs.db",
]);

function parseArgs(argv) {
  const options = {
    tag: null,
    outDir: path.join(ROOT, "dist"),
    checkOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--tag") {
      options.tag = argv[++i];
      if (!options.tag) throw new Error("--tag 需要指定版本标签，例如 v0.1.0");
    } else if (arg === "--out") {
      const out = argv[++i];
      if (!out) throw new Error("--out 需要指定输出目录");
      options.outDir = path.resolve(ROOT, out);
    } else if (arg === "--check-only") {
      options.checkOnly = true;
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return options;
}

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), "utf8"));
}

function verifyVersions(expectedTag) {
  const versions = VERSION_FILES.map((file) => {
    const data = readJson(file);
    if (typeof data.version !== "string" || !SEMVER_RE.test(data.version)) {
      throw new Error(`${file} 中的版本号无效: ${data.version}`);
    }
    return { file, version: data.version };
  });

  const baseVersion = versions[0].version;
  for (const entry of versions.slice(1)) {
    if (entry.version !== baseVersion) {
      throw new Error(
        `版本号不一致: ${versions[0].file}=${baseVersion}，${entry.file}=${entry.version}`
      );
    }
  }

  const tag = expectedTag || `v${baseVersion}`;
  if (expectedTag && expectedTag !== `v${baseVersion}`) {
    throw new Error(`Tag (${expectedTag}) 与仓库版本 (v${baseVersion}) 不一致`);
  }

  return { version: baseVersion, tag };
}

function collectJsFiles(dir) {
  const files = [];
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_COPY_NAMES.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectJsFiles(fullPath));
    } else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) {
      files.push(fullPath);
    }
  }
  return files;
}

function runSyntaxChecks() {
  const files = SYNTAX_CHECK_DIRS.flatMap((rel) => collectJsFiles(path.join(ROOT, rel)));
  for (const file of files) {
    execFileSync(process.execPath, ["--check", file], { stdio: "inherit" });
  }
  console.log(`语法检查通过（共 ${files.length} 个脚本文件）`);
}

function copyFiltered(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (IGNORED_COPY_NAMES.has(entry.name)) continue;
      copyFiltered(path.join(src, entry.name), path.join(dest, entry.name));
    }
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  if (process.platform !== "win32") {
    fs.chmodSync(dest, stat.mode);
  }
}

function writeReleasePackageJson(destPath) {
  const pkg = readJson("package.json");
  delete pkg.devDependencies;
  const releasePkg = {
    ...pkg,
    scripts: {
      setup: pkg.scripts?.setup || "node scripts/install.js",
    },
  };
  fs.writeFileSync(destPath, JSON.stringify(releasePkg, null, 2) + "\n", "utf8");
}

function createZipArchive(stageParent, folderName, zipPath) {
  fs.rmSync(zipPath, { force: true });
  if (process.platform === "win32") {
    const systemTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    if (fs.existsSync(systemTar)) {
      execFileSync(systemTar, ["-a", "-cf", zipPath, "-C", stageParent, folderName], {
        stdio: "inherit",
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
      "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory($env:BL_ZIP_SRC, $env:BL_ZIP_DEST, [System.IO.Compression.CompressionLevel]::Optimal, $true)",
    ], {
      env: { ...process.env, BL_ZIP_SRC: path.join(stageParent, folderName), BL_ZIP_DEST: zipPath },
      stdio: "inherit",
      windowsHide: true,
    });
    return;
  }
  execFileSync("zip", ["-rq", zipPath, folderName], {
    cwd: stageParent,
    stdio: "inherit",
  });
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const { version, tag } = verifyVersions(options.tag);
  console.log(`版本校验通过: ${tag} (${version})`);
  runSyntaxChecks();
  execFileSync(process.execPath, ["--test", "tests/plugin-runtime.test.cjs"], {
    cwd: ROOT,
    stdio: "inherit",
  });

  if (options.checkOnly) return;

  const releaseName = `BiliLoader-${tag}`;
  const stageRoot = path.join(options.outDir, "_stage");
  const releaseDir = path.join(stageRoot, releaseName);
  const zipName = `${releaseName}.zip`;
  const zipPath = path.join(options.outDir, zipName);
  const sumsPath = path.join(options.outDir, "SHA256SUMS.txt");

  fs.rmSync(stageRoot, { recursive: true, force: true });
  fs.mkdirSync(releaseDir, { recursive: true });

  try {
    writeReleasePackageJson(path.join(releaseDir, "package.json"));
    for (const file of ["README.md", "LICENSE", "setup.cmd", "setup.sh"]) {
      copyFiltered(path.join(ROOT, file), path.join(releaseDir, file));
    }
    if (process.platform !== "win32") {
      fs.chmodSync(path.join(releaseDir, "setup.sh"), 0o755);
    }

    copyFiltered(
      path.join(ROOT, "packages/core/package.json"),
      path.join(releaseDir, "packages/core/package.json")
    );
    copyFiltered(
      path.join(ROOT, "packages/core/src"),
      path.join(releaseDir, "packages/core/src")
    );
    copyFiltered(
      path.join(ROOT, "plugins"),
      path.join(releaseDir, "plugins")
    );
    for (const item of RELEASE_SCRIPTS) {
      copyFiltered(
        path.join(ROOT, "scripts", item),
        path.join(releaseDir, "scripts", item)
      );
    }

    createZipArchive(stageRoot, releaseName, zipPath);
    const digest = sha256File(zipPath);
    fs.writeFileSync(sumsPath, `${digest}  ${zipName}\n`, "utf8");

    const sizeKb = (fs.statSync(zipPath).size / 1024).toFixed(1);
    console.log(`已生成发布包: ${path.relative(ROOT, zipPath)} (${sizeKb} KB)`);
    console.log(`SHA256: ${digest}`);
  } finally {
    fs.rmSync(stageRoot, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(`打包失败: ${error.message}`);
  process.exitCode = 1;
}
