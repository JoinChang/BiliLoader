import { renderDownloadProgress } from "./DownloadProgress.js";
import { waitForVueAppContext } from "../utils/vueAppReady.js";

export async function showPluginInstallDialog({ management, onInstalled }) {
  await waitForVueAppContext();
  const { h, render, reactive } = Vue;
  const VDialog = app.__vue_app__.component("VDialog");
  const VButton = app.__vue_app__.component("VButton");
  const VInput = app.__vue_app__.component("VInput");

  const wrapper = document.createElement("div");
  const state = reactive({
    visible: true,
    remoteInput: "",
    installing: null,
    progress: null,
    status: null,
  });

  function close() {
    state.visible = false;
    render(null, wrapper);
  }

  async function install(kind) {
    const input = state.remoteInput.trim();
    if (state.installing || (kind === "remote" && !input)) return;
    state.installing = kind;
    state.status = null;
    const progress = value => { state.progress = value; };
    try {
      const result = kind === "remote"
        ? await management.installPluginFromRemote(input, progress)
        : await management.installPluginFromLocal(progress);
      if (result.canceled) {
        state.status = { type: "info", text: "已取消安装" };
        return;
      }
      if (kind === "remote") state.remoteInput = "";
      const action = result.updated ? "更新" : "安装";
      state.status = {
        type: "success",
        text: `已${action}「${result.name}」v${result.version}，重启客户端后生效。`,
      };
      await onInstalled?.(result);
    } catch (error) {
      state.status = { type: "error", text: error.message || String(error) };
    } finally {
      state.installing = null;
      state.progress = null;
    }
  }

  const DialogView = {
    setup() {
      return () => h(VDialog, {
        visible: state.visible,
        center: true,
        isShowDefaultFooter: false,
        width: 500,
        className: "i_dialog pl_lg pr_lg bl-install-dialog",
        "onUpdate:visible": (val) => {
          if (!val) close();
        },
      }, {
        default: () => h("div", { class: "content-wrapper" }, [
          h("h3", { class: "b_text text1 text_center mt_nsm" }, "安装插件"),
          h("div", { class: "bl-install-panel" }, [
            h("div", { class: "bl-install-section" }, [
              h("p", { class: "b_text text1 fs_4 bl-install-label" }, "远端链接 / GitHub 仓库"),
              h("p", { class: "b_text text3 fs_5 bl-install-hint" },
                "支持 owner/repo、owner/repo@tag、GitHub 仓库或 Release 链接，以及直接的 HTTPS ZIP 地址。"),
              h("div", { class: "bl-install-input-row" }, [
                h("div", { class: "bl-text-input bl-install-input-wrap" }, [
                  h(VInput, {
                    size: "middle",
                    disabled: Boolean(state.installing),
                    placeholder: "例如 owner/repo 或 https://.../plugin.zip",
                    modelValue: state.remoteInput,
                    "onUpdate:modelValue": (val) => {
                      state.remoteInput = val;
                    },
                    onKeydown: (event) => {
                      if (event.key === "Enter") install("remote");
                    },
                  }),
                ]),
                h(VButton, {
                  text: state.installing === "remote" ? "安装中..." : "安装",
                  type: "pink",
                  disabled: Boolean(state.installing) || !state.remoteInput.trim(),
                  onClick: () => install("remote"),
                }),
              ]),
            ]),
            h("div", { class: "bl-install-divider" }),
            h("div", { class: "bl-install-section" }, [
              h("p", { class: "b_text text1 fs_4 bl-install-label" }, "本地安装包"),
              h("p", { class: "b_text text3 fs_5 bl-install-hint" },
                "选择包含 manifest.json 的 ZIP 压缩包导入到用户插件目录。"),
              h("div", { class: "mt_sm" }, [
                h(VButton, {
                  text: state.installing === "local" ? "导入中..." : "选择本地 ZIP 文件",
                  disabled: Boolean(state.installing),
                  onClick: () => install("local"),
                }),
              ]),
            ]),
            state.progress && renderDownloadProgress(state.progress),
            state.status && h("div", {
              class: ["bl-install-status", `is-${state.status.type}`],
            }, state.status.text),
          ]),
        ]),
      });
    },
  };

  render(h(DialogView), wrapper);
}
