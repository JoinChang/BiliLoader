const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { root, observeBiliApp } = require("./helpers.cjs");
const { compareVersions, applyPendingUpdate, writePendingManifest } = require("../packages/core/src/init/updater.js");

test("版本排序忽略构建信息，拒绝残缺和带非法后缀的版本", () => {
  for (const invalid of ["1.2.3oops", "1.x.3", "1.2", "01.2.3", "1.2.3-beta.01", "1.2.3+"]) {
    assert.throws(() => compareVersions("1.2.3", invalid), /版本号/);
  }
  assert.equal(compareVersions("1.2.3+one", "v1.2.3+two"), 0);
  assert.ok(compareVersions("1.2.3-beta.9", "1.2.3-beta.10") > 0);
  assert.ok(compareVersions("1.2.3-beta.10", "1.2.3") > 0);
});

test("重启只应用比本地更新且包内版本与标签一致的暂存包", t => {
  const home = path.join(root, "installed");
  const pending = path.join(root, "pending-update");
  function stage(dir, version) {
    const core = path.join(dir, "packages/core");
    fs.mkdirSync(path.join(core, "src"), { recursive: true });
    for (const parent of [dir, core]) {
      fs.writeFileSync(path.join(parent, "package.json"), JSON.stringify({ version }));
    }
    fs.writeFileSync(path.join(core, "src/entry.js"), "// " + version);
  }
  stage(home, "1.2.0");
  t.mock.method(console, "error", () => {});
  for (const [version, tag] of [["1.1.0", "v1.1.0"], ["1.2.0", "v1.2.0"], ["1.3.0", "v1.4.0"], ["1.3.0", "v1.3.0"]]) {
    stage(pending, version);
    writePendingManifest(pending, { tagName: tag });
    const applied = applyPendingUpdate(root, home);
    assert.equal(applied, tag === "v1.3.0");
    assert.equal(fs.existsSync(pending), false);
    assert.equal(fs.readFileSync(path.join(home, "packages/core/src/entry.js"), "utf8"),
      applied ? "// 1.3.0" : "// 1.2.0");
  }
});

test("屏蔽自动更新时通知客户端可以休眠，手动检查仍可执行", t => {
  const notifications = [];
  const configService = {
    customConfig: {},
    autoUpdateInfoReady$: { next: () => notifications.push(configService.autoUpdateInfo) },
  };
  const check = t.mock.fn(() => "manual");
  const updateService = { checkForUpdate: check };
  t.after(() => { delete global.biliApp; });
  observeBiliApp(true, () => {});
  global.biliApp = { configService, updateService };

  updateService.checkForUpdate(true);
  assert.equal(configService.customConfig.ignorePatchUpdate, true);
  assert.ok(configService.autoUpdateInfo);
  assert.deepEqual(notifications, [configService.autoUpdateInfo]);
  updateService.checkForUpdate(true);
  assert.equal(notifications.length, 1);
  assert.equal(updateService.checkForUpdate(false), "manual");
  assert.deepEqual(check.mock.calls.map(call => call.arguments), [[false]]);
});
