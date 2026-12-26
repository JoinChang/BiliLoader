#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const VERSION_FILES = [
  "package.json",
  "package-lock.json",
  "packages/core/package.json",
  "plugins/bililoader-extension/manifest.json",
];

function git(args, options = {}) {
  const out = execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    ...options,
  });
  return typeof out === "string" ? out.trim() : "";
}

function parseArgs(argv) {
  let versionArg = null;
  let dryRun = false;
  let push = true;

  for (const arg of argv) {
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--no-push") {
      push = false;
    } else if (arg.startsWith("-")) {
      throw new Error(`未知参数: ${arg}`);
    } else if (!versionArg) {
      versionArg = arg;
    } else {
      throw new Error(`多余的参数: ${arg}`);
    }
  }

  if (!versionArg) {
    throw new Error("用法: npm run release -- <version> [--dry-run] [--no-push]（例如 npm run release -- 0.1.0）");
  }

  const version = versionArg.replace(/^v/i, "");
  if (!SEMVER_RE.test(version)) {
    throw new Error(`版本号格式无效: ${versionArg}（应为 X.Y.Z 或 X.Y.Z-beta.1）`);
  }

  return { version, tag: `v${version}`, dryRun, push };
}

function tagExists(tag) {
  try {
    execFileSync("git", ["rev-parse", "-q", "--verify", `refs/tags/${tag}`], {
      cwd: ROOT,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function updateVersionFile(relPath, nextVersion) {
  const filePath = path.join(ROOT, relPath);
  const raw = fs.readFileSync(filePath, "utf8");
  const lineEnding = raw.includes("\r\n") ? "\r\n" : "\n";
  const data = JSON.parse(raw);
  data.version = nextVersion;
  if (relPath === "package-lock.json") data.packages[""].version = nextVersion;
  const formatted = JSON.stringify(data, null, 2).replace(/\n/g, lineEnding) + lineEnding;
  fs.writeFileSync(filePath, formatted, "utf8");
}

function main() {
  const { version, tag, dryRun, push } = parseArgs(process.argv.slice(2));

  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== "main") {
    throw new Error(`请在 main 分支执行发版（当前分支: ${branch}）`);
  }

  const trackedDirty = git(["status", "--porcelain", "--untracked-files=no"]);
  if (trackedDirty) {
    throw new Error("工作区存在未提交的已跟踪更改，请先提交或清理后再发版");
  }

  if (tagExists(tag)) {
    throw new Error(`标签 ${tag} 已存在`);
  }

  const currentVersion = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
  console.log(`准备发版: v${currentVersion} -> ${tag}`);

  if (dryRun) {
    console.log("[dry-run] 将更新以下版本文件:");
    for (const file of VERSION_FILES) console.log(`  - ${file}`);
    console.log(`[dry-run] 将运行语法检查和回归测试并创建提交: chore(release): ${tag}`);
    console.log(`[dry-run] 将创建标签: ${tag}`);
    if (push) {
      console.log(`[dry-run] 将推送 main 分支与标签 ${tag} 到 origin`);
    }
    return;
  }

  const snapshots = VERSION_FILES.map((file) => ({
    file,
    content: fs.readFileSync(path.join(ROOT, file), "utf8"),
  }));

  try {
    for (const file of VERSION_FILES) {
      updateVersionFile(file, version);
    }
    execFileSync(process.execPath, [path.join(__dirname, "pack-release.mjs"), "--tag", tag, "--check-only"], {
      cwd: ROOT,
      stdio: "inherit",
    });
  } catch (error) {
    for (const snap of snapshots) {
      fs.writeFileSync(path.join(ROOT, snap.file), snap.content, "utf8");
    }
    throw error;
  }

  git(["add", ...VERSION_FILES], { stdio: "inherit" });
  git(["commit", "-m", `chore(release): ${tag}`], { stdio: "inherit" });
  git(["tag", "-a", tag, "-m", `Release ${tag}`], { stdio: "inherit" });

  if (push) {
    git(["push", "origin", "main"], { stdio: "inherit" });
    git(["push", "origin", tag], { stdio: "inherit" });
    console.log(`已推送 ${tag}，GitHub Actions 将自动构建并发布 Release。`);
  } else {
    console.log(`已本地提交并创建标签 ${tag}（未推送）。确认无误后执行: git push origin main && git push origin ${tag}`);
  }
}

try {
  main();
} catch (error) {
  console.error(`发版失败: ${error.message}`);
  process.exitCode = 1;
}
