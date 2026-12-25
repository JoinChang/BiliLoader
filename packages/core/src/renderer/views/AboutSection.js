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

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

export function createAboutSection(view) {
  const { h, reactive } = Vue;
  const VButton = app.__vue_app__.component("VButton");
  const state = reactive({
    checking: false,
    updating: false,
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
              text: state.updating ? "更新中..." : (state.checking ? "检查中..." : "检查更新"),
              disabled: state.checking || state.updating,
              onClick: () => handleCheckUpdate(view.config, state),
            }),
          ]),
          h("span", { class: "bl-about-divider", "aria-hidden": "true" }),
          h(VButton, {
            text: "打开配置目录",
            onClick: () => BiliLoader.api.openProfileFolder(),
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
      channelSelect.setValue(normalizeUpdateChannel(view.config.get("updateChannel")));
    },
  };
}

async function handleCheckUpdate(config, state) {
  if (state.checking || state.updating) return;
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
        onConfirm: () => handleDownloadUpdate(result, state),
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

function handleDownloadUpdate(result, aboutState) {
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

  let unsubscribe = null;

  function cleanup() {
    unsubscribe?.();
    unsubscribe = null;
    if (aboutState) aboutState.updating = false;
  }

  function close() {
    if (state.phase === "downloading" || state.phase === "extracting") return;
    state.visible = false;
    cleanup();
    render(null, wrapper);
  }

  async function startDownload() {
    if (aboutState) aboutState.updating = true;
    state.phase = "downloading";
    state.receivedBytes = 0;
    state.totalBytes = 0;
    state.percent = null;
    state.error = null;

    unsubscribe?.();
    unsubscribe = BiliLoader.api.onUpdateProgress?.((progress) => {
      if (!progress || typeof progress !== "object") return;
      if (progress.phase === "downloading" || progress.phase === "extracting") {
        state.phase = progress.phase;
        state.receivedBytes = Number(progress.receivedBytes) || 0;
        state.totalBytes = Number(progress.totalBytes) || 0;
        state.percent = typeof progress.percent === "number" ? progress.percent : null;
      }
    }) || null;

    try {
      await BiliLoader.api.updateBiliLoader(result.zipUrl);
      state.phase = "ready";
      state.percent = 100;
    } catch (e) {
      state.phase = "error";
      state.error = e.message || String(e);
    } finally {
      cleanup();
    }
  }

  const ProgressDialogView = {
    setup() {
      return () => {
        const busy = state.phase === "downloading" || state.phase === "extracting";
        const isIndeterminate = state.phase === "downloading" && state.percent === null;
        const fillWidth = state.phase === "extracting" || state.phase === "ready"
          ? 100
          : (typeof state.percent === "number" ? state.percent : 0);

        let title = "正在下载更新";
        if (state.phase === "extracting") title = "正在准备更新";
        else if (state.phase === "ready") title = "下载完成";
        else if (state.phase === "error") title = "更新失败";

        let stageText = `正在下载 ${result.latest}...`;
        if (state.phase === "extracting") stageText = "正在解压并校验更新包...";

        let sizeText = "正在连接下载服务器...";
        if (state.phase === "extracting") {
          sizeText = state.totalBytes > 0 ? `已下载 ${formatBytes(state.totalBytes)}` : "即将完成";
        } else if (state.totalBytes > 0) {
          sizeText = `${formatBytes(state.receivedBytes)} / ${formatBytes(state.totalBytes)}`;
        } else if (state.receivedBytes > 0) {
          sizeText = `已下载 ${formatBytes(state.receivedBytes)}`;
        }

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
            busy && h("div", { class: "bl-update-progress" }, [
              h("div", { class: "bl-update-progress-head" }, [
                h("span", { class: "text2" }, stageText),
                h("span", { class: "bl-update-progress-pct" },
                  typeof state.percent === "number" ? `${state.percent}%` : ""),
              ]),
              h("div", { class: "bl-update-progress-track" }, [
                h("div", {
                  class: ["bl-update-progress-fill", isIndeterminate && "is-indeterminate"],
                  style: isIndeterminate ? undefined : { width: `${fillWidth}%` },
                }),
              ]),
              h("p", { class: "bl-update-progress-meta text3" }, sizeText),
            ]),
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
                onClick: () => {
                  cleanup();
                  BiliLoader.api.relaunch();
                },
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
