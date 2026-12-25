import { ConfirmDialog, Margin, Select } from "../components/index.js";
import {
  UPDATE_CHANNELS,
  checkUpdate,
  normalizeUpdateChannel,
} from "../utils/updater.js";

const CHANNEL_OPTIONS = [
  { label: "正式版", value: UPDATE_CHANNELS.STABLE },
  { label: "测试版（Beta）", value: UPDATE_CHANNELS.BETA },
];

export function createAboutSection(view) {
  const { h, reactive } = Vue;
  const VButton = app.__vue_app__.component("VButton");
  const state = reactive({
    checking: false,
  });

  const channelSelect = new Select({
    defaultValue: normalizeUpdateChannel(view.config.get("updateChannel")),
    options: CHANNEL_OPTIONS,
    onChange: async (value) => {
      const ok = await view.config.set("updateChannel", value);
      if (!ok) {
        channelSelect.setValue(normalizeUpdateChannel(view.config.get("updateChannel")));
      }
    },
    margin: { marginTop: Margin.NONE },
  });

  const runtimeText = [
    `Electron ${BiliLoader.versions.electron}`,
    `Chromium ${BiliLoader.versions.chrome}`,
    `Node ${BiliLoader.versions.node}`,
  ].join(" · ");

  const AboutPanel = {
    setup() {
      return () => h("div", { class: "bl-about-panel" }, [
        h("div", { class: "bl-about-meta" }, [
          h("div", { class: "bl-about-row" }, [
            h("span", { class: "bl-about-label" }, "当前版本"),
            h("span", { class: "bl-about-value is-version" }, BiliLoader.versions.bili_loader),
          ]),
          h("div", { class: "bl-about-row" }, [
            h("span", { class: "bl-about-label" }, "运行环境"),
            h("span", { class: "bl-about-value is-muted" }, runtimeText),
          ]),
        ]),
        h("div", { class: "bl-about-actions" }, [
          h("div", { class: "bl-about-update-group" }, [
            h("div", { class: "bl-about-channel", title: "更新通道" }, [
              channelSelect.renderVNode(),
            ]),
            h(VButton, {
              text: state.checking ? "检查中..." : "检查更新",
              disabled: state.checking,
              onClick: () => handleCheckUpdate(view.config, state),
            }),
          ]),
          h("span", { class: "bl-about-divider", "aria-hidden": "true" }),
          h(VButton, {
            text: "打开配置目录",
            onClick: () => BiliLoader.api.openExternal(BiliLoader.path.profile),
          }),
        ]),
      ]);
    },
  };

  view.createSettingsItem({
    name: "关于 BiliLoader",
    className: "bl-about-item",
    children: [h(AboutPanel)],
  });

  return {
    syncConfig() {
      channelSelect.setValue(normalizeUpdateChannel(view.config.get("updateChannel")));
    },
  };
}

async function handleCheckUpdate(config, state) {
  if (state.checking) return;
  state.checking = true;
  try {
    const channel = normalizeUpdateChannel(config.get("updateChannel"));
    const result = await checkUpdate({ channel });
    if (result.hasUpdate) {
      await new ConfirmDialog({
        title: "发现新版本",
        content: `当前版本：${result.current}，最新版本：${result.latest}`,
        confirmText: "下载更新",
        cancelText: "暂不更新",
        onConfirm: () => handleDownloadUpdate(result),
      }).show();
    } else if (!result.latest) {
      const content = result.channel === UPDATE_CHANNELS.STABLE && result.hasPrerelease
        ? "当前正式版通道暂无可用版本，可切换到测试版通道检查更新。"
        : "当前更新通道暂无可用版本。";
      await new ConfirmDialog({
        title: "检查更新",
        content,
      }).show();
    } else {
      await new ConfirmDialog({
        title: "检查更新",
        content: "当前已是最新版本。",
      }).show();
    }
  } catch (e) {
    await new ConfirmDialog({
      title: "检查更新失败",
      content: e.message,
    }).show();
  } finally {
    state.checking = false;
  }
}

async function handleDownloadUpdate(result) {
  try {
    await BiliLoader.api.updateBiliLoader(result.zipUrl);
    await new ConfirmDialog({
      title: "下载完成",
      content: `${result.latest} 已准备就绪，重启客户端后自动应用。`,
      confirmText: "立即重启",
      cancelText: "稍后重启",
      onConfirm: () => BiliLoader.api.relaunch(),
    }).show();
  } catch (e) {
    await new ConfirmDialog({
      title: "更新失败",
      content: e.message,
    }).show();
  }
}
