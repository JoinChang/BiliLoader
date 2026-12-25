import { renderDownloadProgress } from "./DownloadProgress.js";
import { ConfirmDialog, Margin, Select } from "../components/index.js";
import {
  UPDATE_CHANNELS,
  normalizeUpdateChannel,
} from "../utils/updater.js";

const CHANNEL_OPTIONS = [
  { label: "正式版", value: UPDATE_CHANNELS.STABLE },
  { label: "测试版（Beta）", value: UPDATE_CHANNELS.BETA },
];

export function createAboutSection(view, management) {
  const { versions } = management;
  const currentChannel = () => normalizeUpdateChannel(view.config.get("updateChannel"), versions.bili_loader);
  const { h, reactive } = Vue;
  const VButton = app.__vue_app__.component("VButton");
  const state = reactive({
    checking: false,
    updating: false,
  });

  const channelSelect = new Select({
    defaultValue: currentChannel(),
    options: CHANNEL_OPTIONS,
    onChange: async (value) => {
      const ok = await view.config.set("updateChannel", value);
      if (!ok) {
        channelSelect.setValue(currentChannel());
      }
    },
    margin: { marginTop: Margin.NONE },
  });

  const runtimeText = [
    `Electron ${versions.electron}`,
    `Chromium ${versions.chrome}`,
    `Node ${versions.node}`,
  ].join(" · ");

  const AboutPanel = {
    setup() {
      return () => h("div", { class: "bl-about-panel" }, [
        h("div", { class: "bl-about-meta" }, [
          h("div", { class: "bl-about-row" }, [
            h("span", { class: "bl-about-label" }, "当前版本"),
            h("span", { class: "bl-about-value is-version" }, versions.bili_loader),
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
              text: state.updating ? "更新中..." : (state.checking ? "检查中..." : "检查更新"),
              disabled: state.checking || state.updating,
              onClick: () => handleCheckUpdate(currentChannel(), state, management),
            }),
          ]),
          h("span", { class: "bl-about-divider", "aria-hidden": "true" }),
          h(VButton, {
            text: "打开配置目录",
            onClick: () => management.openProfileFolder(),
          }),
        ]),
      ]);
    },
  };

  view.createSettingsItem({
    name: "关于 BiliLoader",
    id: "bililoader-about",
    order: Infinity,
    children: [h(AboutPanel)],
  });

  return {
    syncConfig() {
      channelSelect.setValue(currentChannel());
    },
  };
}

async function handleCheckUpdate(channel, state, management) {
  if (state.checking || state.updating) return;
  state.checking = true;
  try {
    const result = await management.checkBiliLoaderUpdate({ channel });
    if (result.hasUpdate) {
      await new ConfirmDialog({
        title: "发现新版本",
        content: `当前版本：${result.current}，最新版本：${result.latest}`,
        confirmText: "下载更新",
        cancelText: "暂不更新",
        onConfirm: () => handleDownloadUpdate(result, state, management),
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

function handleDownloadUpdate(result, aboutState, management) {
  const { h, render, reactive } = Vue;
  const VDialog = app.__vue_app__.component("VDialog");
  const VButton = app.__vue_app__.component("VButton");

  const wrapper = document.createElement("div");
  const state = reactive({
    visible: true,
    phase: "downloading",
    receivedBytes: 0,
    totalBytes: 0,
    percent: null,
    error: null,
  });

  function close() {
    if (state.phase === "downloading" || state.phase === "extracting") return;
    state.visible = false;
    render(null, wrapper);
  }

  async function startDownload() {
    aboutState.updating = true;
    state.phase = "downloading";
    state.receivedBytes = 0;
    state.totalBytes = 0;
    state.percent = null;
    state.error = null;

    function onProgress(progress) {
      if (!progress || typeof progress !== "object") return;
      if (progress.phase === "downloading" || progress.phase === "extracting") {
        state.phase = progress.phase;
        state.receivedBytes = Number(progress.receivedBytes) || 0;
        state.totalBytes = Number(progress.totalBytes) || 0;
        state.percent = typeof progress.percent === "number" ? progress.percent : null;
      }
    }

    try {
      await management.updateBiliLoader(result.zipUrl, onProgress);
      state.phase = "ready";
      state.percent = 100;
    } catch (e) {
      state.phase = "error";
      state.error = e.message || String(e);
    } finally {
      aboutState.updating = false;
    }
  }

  const ProgressDialogView = {
    setup() {
      return () => {
        const busy = state.phase === "downloading" || state.phase === "extracting";
        let title = "正在下载更新";
        if (state.phase === "extracting") title = "正在准备更新";
        else if (state.phase === "ready") title = "下载完成";
        else if (state.phase === "error") title = "更新失败";

        let stageText = `正在下载 ${result.latest}...`;
        if (state.phase === "extracting") stageText = "正在解压并校验更新包...";

        return h(VDialog, {
          visible: state.visible,
          center: true,
          isShowDefaultFooter: false,
          width: 360,
          className: "i_dialog py_lg",
          "onUpdate:visible": (val) => {
            if (!val && !busy) close();
          },
        }, {
          default: () => h("div", { class: "content-wrapper" }, [
            h("h3", { class: "b_text text1 text_center mt_sm" }, title),
            busy && renderDownloadProgress(state, stageText),
            state.phase === "ready" && h("p", { class: "b_text text2 text_center mt_md" },
              `${result.latest} 已准备就绪，重启客户端后自动应用。`),
            state.phase === "error" && h("p", { class: "b_text text2 text_center mt_md" },
              state.error || "下载或解压失败"),
            state.phase === "ready" && h("div", { class: "mt_xl text_center dialog_btns" }, [
              h(VButton, {
                text: "稍后重启",
                onClick: close,
                style: "margin-right: 12px;",
              }),
              h(VButton, {
                text: "立即重启",
                type: "pink",
                onClick: () => management.relaunch(),
              }),
            ]),
            state.phase === "error" && h("div", { class: "mt_xl text_center dialog_btns" }, [
              h(VButton, {
                text: "关闭",
                onClick: close,
                style: "margin-right: 12px;",
              }),
              h(VButton, {
                text: "重试",
                type: "pink",
                onClick: () => startDownload(),
              }),
            ]),
          ]),
        });
      };
    },
  };

  render(h(ProgressDialogView), wrapper);
  startDownload();
}
