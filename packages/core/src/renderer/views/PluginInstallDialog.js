import { waitForVueAppContext } from "../utils/vueAppReady.js";
import { ConfirmDialog } from "../components/index.js";

function askOverwriteConfirm(message) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (confirmed) => {
      if (settled) return;
      settled = true;
      resolve(confirmed);
    };
    const dialog = new ConfirmDialog({
      title: "覆盖插件确认",
      content: message,
      confirmText: "继续安装",
      cancelText: "取消",
      width: 400,
      danger: true,
      onConfirm: () => done(true),
      onCancel: () => done(false),
    });
    const origHide = dialog.hide.bind(dialog);
    dialog.hide = () => {
      origHide();
      done(false);
    };
    dialog.show();
  });
}

export async function showPluginInstallDialog({ onInstalled } = {}) {
  await waitForVueAppContext();
  const { h, render, reactive } = Vue;
  const VDialog = app.__vue_app__.component("VDialog");
  const VButton = app.__vue_app__.component("VButton");
  const VInput = app.__vue_app__.component("VInput");

  const wrapper = document.createElement("div");
  const state = reactive({
    visible: true,
    remoteInput: "",
    installingRemote: false,
    installingLocal: false,
    status: null,
  });

  function close() {
    state.visible = false;
    render(null, wrapper);
  }

  async function handleRemoteInstall() {
    const input = state.remoteInput.trim();
    if (!input || state.installingRemote) return;
    state.installingRemote = true;
    state.status = { type: "info", text: "正在下载并校验插件包..." };
    try {
      let result = await BiliLoader.api.installPluginFromRemote(input);
      if (result?.requiresConfirm) {
        const confirmed = await askOverwriteConfirm(result.confirmMessage);
        if (!confirmed) {
          state.status = { type: "info", text: "已取消安装" };
          return;
        }
        result = await BiliLoader.api.installPluginFromRemote(input, { allowOverwrite: true });
      }
      state.remoteInput = "";
      const action = result.updated ? "更新" : "安装";
      state.status = {
        type: "success",
        text: `已${action}「${result.name}」v${result.version}，重启客户端后生效。`,
      };
      await onInstalled?.();
    } catch (error) {
      state.status = { type: "error", text: error.message || String(error) };
    } finally {
      state.installingRemote = false;
    }
  }

  async function handleLocalInstall() {
    if (state.installingLocal) return;
    state.installingLocal = true;
    try {
      const result = await BiliLoader.api.installPluginFromLocal();
      if (result.canceled) return;
      const action = result.updated ? "更新" : "安装";
      state.status = {
        type: "success",
        text: `已${action}「${result.name}」v${result.version}，重启客户端后生效。`,
      };
      await onInstalled?.();
    } catch (error) {
      state.status = { type: "error", text: error.message || String(error) };
    } finally {
      state.installingLocal = false;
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
                    disabled: state.installingRemote,
                    placeholder: "例如 owner/repo 或 https://.../plugin.zip",
                    modelValue: state.remoteInput,
                    "onUpdate:modelValue": (val) => {
                      state.remoteInput = val;
                    },
                    onKeydown: (event) => {
                      if (event.key === "Enter") handleRemoteInstall();
                    },
                  }),
                ]),
                h(VButton, {
                  text: state.installingRemote ? "安装中..." : "安装",
                  type: "pink",
                  disabled: state.installingRemote || !state.remoteInput.trim(),
                  onClick: handleRemoteInstall,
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
                  text: state.installingLocal ? "导入中..." : "选择本地 ZIP 文件",
                  disabled: state.installingLocal || state.installingRemote,
                  onClick: handleLocalInstall,
                }),
              ]),
            ]),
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
