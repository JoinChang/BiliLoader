import { ConfirmDialog, Toast } from "../components/index.js";
import { showPluginInstallDialog } from "./PluginInstallDialog.js";

const SORT_ARROW_ICON = '<path fill="none" stroke-linejoin="round" stroke-linecap="round" stroke-width="145.067" stroke="currentColor" d="m341.333 170.667 341.334 341.332-341.334 341.335"></path>';

const INSTALLED_SORT_OPTIONS = [
  { label: "默认排序", value: "default" },
  { label: "名称 A-Z", value: "name-asc" },
  { label: "名称 Z-A", value: "name-desc" },
  { label: "已启用优先", value: "status" },
  { label: "最近安装", value: "installed-desc" },
];

const REGISTRY_SORT_OPTIONS = [
  { label: "默认顺序", value: "default" },
  { label: "名称 A-Z", value: "name-asc" },
  { label: "名称 Z-A", value: "name-desc" },
  { label: "可更新优先", value: "updatable-first" },
];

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

function toSafeHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function compareNames(left, right) {
  return String(left || "").localeCompare(String(right || ""), "zh-Hans-CN");
}

function getInstalledTimestamp(plugin) {
  const ts = Date.parse(plugin.installSource?.installedAt || "");
  return Number.isNaN(ts) ? 0 : ts;
}

function isNewerVersion(current, latest) {
  if (!current || !latest) return false;
  const parse = (ver) => {
    const cleaned = String(ver).trim().replace(/^v/i, "");
    const [corePart, pre = ""] = cleaned.split("-", 2);
    return {
      core: corePart.split(".").map((seg) => {
        const num = parseInt(seg, 10);
        return Number.isNaN(num) ? 0 : num;
      }),
      pre,
    };
  };
  const left = parse(current);
  const right = parse(latest);
  const len = Math.max(left.core.length, right.core.length);
  for (let idx = 0; idx < len; idx++) {
    const diff = (right.core[idx] || 0) - (left.core[idx] || 0);
    if (diff !== 0) return diff > 0;
  }
  if (left.pre && !right.pre) return true;
  if (!left.pre && right.pre) return false;
  return right.pre.localeCompare(left.pre) > 0;
}

function showUninstallDialog(plugin, onConfirmed) {
  const { h, render, reactive } = Vue;
  const VDialog = app.__vue_app__.component("VDialog");
  const VButton = app.__vue_app__.component("VButton");
  const VCheckbox = app.__vue_app__.component("VCheckbox");

  const wrapper = document.createElement("div");
  const state = reactive({
    visible: true,
    removeData: false,
    busy: false,
  });

  function close() {
    state.visible = false;
    render(null, wrapper);
  }

  async function confirm() {
    if (state.busy) return;
    state.busy = true;
    try {
      await onConfirmed({ removeData: plugin.overridesBuiltin ? false : state.removeData });
      close();
    } catch (error) {
      state.busy = false;
      Toast.show({ content: `操作失败：${error.message || error}`, duration: 3500 });
    }
  }

  const UninstallDialogView = {
    setup() {
      const title = plugin.overridesBuiltin ? "恢复内置版本" : "卸载插件";
      const description = plugin.overridesBuiltin
        ? `确定移除「${plugin.name}」的用户覆盖版本，并恢复使用内置版本吗？`
        : `确定要卸载插件「${plugin.name}」吗？`;

      return () => h(VDialog, {
        visible: state.visible,
        center: true,
        isShowDefaultFooter: false,
        width: 360,
        className: "i_dialog py_lg",
        "onUpdate:visible": (val) => {
          if (!val && !state.busy) close();
        },
      }, {
        default: () => h("div", { class: "content-wrapper" }, [
          h("h3", { class: "b_text text1 text_center mt_sm" }, title),
          h("p", { class: "b_text text2 text_center mt_md" }, description),
          !plugin.overridesBuiltin && h("div", { class: "mt_md", style: "display: flex; justify-content: center;" }, [
            h(VCheckbox, {
              label: "同时删除插件配置与数据",
              theme: "pink",
              size: "small",
              disabled: state.busy,
              modelValue: state.removeData,
              "onUpdate:modelValue": (val) => {
                state.removeData = val;
              },
            }),
          ]),
          h("div", { class: "mt_xl text_center dialog_btns" }, [
            h(VButton, {
              text: "取消",
              disabled: state.busy,
              onClick: close,
              style: "margin-right: 12px;",
            }),
            h(VButton, {
              text: state.busy ? "处理中..." : (plugin.overridesBuiltin ? "恢复内置" : "卸载"),
              type: "danger",
              disabled: state.busy,
              onClick: confirm,
            }),
          ]),
        ]),
      });
    },
  };

  render(h(UninstallDialogView), wrapper);
}

function formatSourceBadge(plugin) {
  if (plugin.overridesBuiltin) return "覆盖内置";
  if (plugin.source === "builtin") return "内置";
  if (plugin.installSource?.type === "github") return "GitHub";
  if (plugin.installSource?.type === "registry") return "插件源";
  if (plugin.installSource?.type === "zip") return "远端";
  return "本地";
}

function buildInstalledIndex(list) {
  const index = {};
  for (const item of list || []) {
    if (!item.uninstalled) index[item.id] = item;
  }
  return index;
}

function formatRegistryUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return url;
  }
}

function renderInfoIcon() {
  const { h } = Vue;
  return h("svg", {
    class: "bl-plugin-banner-icon",
    viewBox: "0 0 16 16",
    width: 15,
    height: 15,
    fill: "none",
  }, [
    h("circle", { cx: 8, cy: 8, r: 6.5, stroke: "currentColor", "stroke-width": "1.4" }),
    h("path", { d: "M8 7.2V11", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round" }),
    h("circle", { cx: 8, cy: 5, r: 0.85, fill: "currentColor" }),
  ]);
}

function renderChevron(expanded) {
  const { h } = Vue;
  return h("svg", {
    class: ["bl-provider-chevron", expanded && "is-expanded"],
    viewBox: "0 0 12 12",
    width: 12,
    height: 12,
    fill: "none",
  }, [
    h("path", {
      d: "M4.25 2.5L7.75 6L4.25 9.5",
      stroke: "currentColor",
      "stroke-width": "1.6",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    }),
  ]);
}

export function mountPluginsView(container, { config }) {
  const { h, render, reactive } = Vue;
  const VButton = app.__vue_app__.component("VButton");
  const VCheckbox = app.__vue_app__.component("VCheckbox");
  const VDropdown = app.__vue_app__.component("VDropdown");
  const VInput = app.__vue_app__.component("VInput");

  const savedRegistries = Array.isArray(config.get("pluginRegistries"))
    ? [...config.get("pluginRegistries")]
    : [];

  const initialExpanded = {};
  for (const url of savedRegistries) {
    initialExpanded[url] = true;
  }

  const state = reactive({
    activeSubTab: "installed",

    loading: true,
    globalEnabled: true,
    plugins: [],
    installedQuery: "",
    installedFilter: "all",
    installedSort: "default",
    checkingUpdates: false,
    updates: {},
    updatingIds: {},
    togglingIds: {},
    error: null,

    registries: savedRegistries,
    registryStates: {},
    expandedRegistries: initialExpanded,
    showAddRegistry: false,
    newRegistryInput: "",
    addingRegistry: false,
    addRegistryError: null,
    registryQuery: "",
    registryFilter: "all",
    registrySort: "default",
    installingItemKey: null,
  });

  function syncConfig() {
    const next = Array.isArray(config.get("pluginRegistries"))
      ? [...config.get("pluginRegistries")]
      : [];
    state.registries = next;
    const nextSet = new Set(next);
    const nextStates = {};
    for (const url of Object.keys(state.registryStates)) {
      if (nextSet.has(url)) nextStates[url] = state.registryStates[url];
    }
    state.registryStates = nextStates;

    const nextExpanded = {};
    for (const url of Object.keys(state.expandedRegistries)) {
      if (nextSet.has(url)) nextExpanded[url] = state.expandedRegistries[url];
    }
    for (const url of next) {
      if (!(url in nextExpanded)) nextExpanded[url] = true;
    }
    state.expandedRegistries = nextExpanded;

    if (state.activeSubTab === "registry") {
      ensureRegistriesLoaded();
    }
  }

  async function refreshPlugins() {
    try {
      const data = await BiliLoader.api.listPlugins();
      const preloadErrors = window.BiliLoaderPreloadErrors || {};
      state.globalEnabled = data.globalEnabled;
      state.plugins = data.plugins.map((plugin) => ({
        ...plugin,
        error: plugin.error || preloadErrors[plugin.id]?.message || null,
      }));
      state.error = null;
    } catch (error) {
      state.error = error.message || String(error);
    } finally {
      state.loading = false;
    }
  }

  async function handleTogglePlugin(plugin, nextEnabled) {
    if (state.togglingIds[plugin.id]) return;
    state.togglingIds = { ...state.togglingIds, [plugin.id]: true };
    try {
      const data = await BiliLoader.api.setPluginEnabled(plugin.id, nextEnabled);
      const preloadErrors = window.BiliLoaderPreloadErrors || {};
      state.globalEnabled = data.globalEnabled;
      state.plugins = data.plugins.map((item) => ({
        ...item,
        error: item.error || preloadErrors[item.id]?.message || null,
      }));
    } catch (error) {
      Toast.show({ content: `切换失败：${error.message || error}`, duration: 3000 });
    } finally {
      const next = { ...state.togglingIds };
      delete next[plugin.id];
      state.togglingIds = next;
    }
  }

  async function handleCheckUpdates() {
    if (state.checkingUpdates) return;
    const updatableCount = state.plugins.filter((plugin) => plugin.canCheckUpdate).length;
    if (updatableCount === 0) {
      Toast.show({ content: "当前没有可检查更新的远端插件" });
      return;
    }
    state.checkingUpdates = true;
    try {
      const results = await BiliLoader.api.checkPluginUpdate();
      state.updates = results || {};
      const values = Object.values(state.updates);
      const found = values.filter((item) => item.hasUpdate).length;
      const failed = values.filter((item) => item.error).length;
      if (found > 0) {
        Toast.show({ content: `发现 ${found} 个插件有新版本` });
      } else if (failed > 0) {
        Toast.show({ content: `${failed} 个插件检查更新失败`, duration: 3000 });
      } else {
        Toast.show({ content: "所有远端插件均已是最新版本" });
      }
    } catch (error) {
      Toast.show({ content: `检查更新失败：${error.message || error}`, duration: 3000 });
    } finally {
      state.checkingUpdates = false;
    }
  }

  async function handleUpdatePlugin(plugin) {
    const updateInfo = state.updates[plugin.id];
    if (!updateInfo || state.updatingIds[plugin.id]) return;
    state.updatingIds = { ...state.updatingIds, [plugin.id]: true };
    try {
      const payload = updateInfo.registryUrl
        ? {
            expectedId: plugin.id,
            allowOverwrite: true,
            downloadUrl: updateInfo.downloadUrl,
            repository: updateInfo.repository,
            registryUrl: updateInfo.registryUrl,
          }
        : (updateInfo.source || updateInfo.downloadUrl);
      const result = await BiliLoader.api.installPluginFromRemote(
        payload,
        { expectedId: plugin.id, allowOverwrite: true }
      );
      const nextUpdates = { ...state.updates };
      delete nextUpdates[plugin.id];
      state.updates = nextUpdates;
      await refreshPlugins();
      Toast.show({ content: `已更新「${result.name}」至 v${result.version}` });
    } catch (error) {
      Toast.show({ content: `更新失败：${error.message || error}`, duration: 3500 });
    } finally {
      const nextUpdating = { ...state.updatingIds };
      delete nextUpdating[plugin.id];
      state.updatingIds = nextUpdating;
    }
  }

  function handleUninstall(plugin) {
    showUninstallDialog(plugin, async ({ removeData }) => {
      const result = await BiliLoader.api.uninstallPlugin(plugin.id, { removeData });
      const nextUpdates = { ...state.updates };
      delete nextUpdates[plugin.id];
      state.updates = nextUpdates;
      await refreshPlugins();
      Toast.show({
        content: result.restoredBuiltin
          ? `已恢复「${plugin.name}」为内置版本`
          : `已卸载「${plugin.name}」`,
      });
    });
  }

  async function loadRegistry(url) {
    const targetUrl = String(url || "").trim();
    if (!targetUrl) return null;
    const existing = state.registryStates[targetUrl];
    if (existing?.loading) return existing.data || null;

    state.registryStates = {
      ...state.registryStates,
      [targetUrl]: {
        loading: true,
        error: null,
        data: existing?.data || null,
      },
    };
    try {
      const data = await BiliLoader.api.fetchPluginRegistry(targetUrl);
      state.registryStates = {
        ...state.registryStates,
        [targetUrl]: {
          loading: false,
          error: null,
          data,
        },
      };
      return data;
    } catch (error) {
      state.registryStates = {
        ...state.registryStates,
        [targetUrl]: {
          loading: false,
          error: error.message || String(error),
          data: null,
        },
      };
      return null;
    }
  }

  function ensureRegistriesLoaded() {
    for (const url of state.registries) {
      const entry = state.registryStates[url];
      if (!entry || (!entry.loading && !entry.data && !entry.error)) {
        loadRegistry(url);
      }
    }
  }

  function refreshAllRegistries() {
    for (const url of state.registries) {
      loadRegistry(url);
    }
  }

  async function handleAddRegistry() {
    const url = state.newRegistryInput.trim();
    if (!url || state.addingRegistry) return;
    state.addingRegistry = true;
    state.addRegistryError = null;
    try {
      const data = await BiliLoader.api.fetchPluginRegistry(url);
      const normalizedUrl = data.url;
      state.registryStates = {
        ...state.registryStates,
        [normalizedUrl]: {
          loading: false,
          error: null,
          data,
        },
      };
      state.expandedRegistries = {
        ...state.expandedRegistries,
        [normalizedUrl]: true,
      };
      if (!state.registries.includes(normalizedUrl)) {
        state.registries = [...state.registries, normalizedUrl];
        await config.set("pluginRegistries", state.registries);
      }
      state.newRegistryInput = "";
      state.showAddRegistry = false;
    } catch (error) {
      state.addRegistryError = error.message || String(error);
    } finally {
      state.addingRegistry = false;
    }
  }

  async function handleRemoveRegistry(url) {
    state.registries = state.registries.filter((item) => item !== url);
    const nextStates = { ...state.registryStates };
    delete nextStates[url];
    state.registryStates = nextStates;
    const nextExpanded = { ...state.expandedRegistries };
    delete nextExpanded[url];
    state.expandedRegistries = nextExpanded;
    await config.set("pluginRegistries", state.registries);
  }

  function toggleRegistryExpanded(url) {
    state.expandedRegistries = {
      ...state.expandedRegistries,
      [url]: !state.expandedRegistries[url],
    };
  }

  async function handleInstallRegistryItem(item) {
    const itemKey = item.id || item.downloadUrl || item.repository || item.name;
    if (state.installingItemKey) return;
    state.installingItemKey = itemKey;
    try {
      const payload = {
        expectedId: item.id || null,
        downloadUrl: item.downloadUrl,
        repository: item.repository,
        registryUrl: item.registryUrl,
      };
      let result = await BiliLoader.api.installPluginFromRemote(payload);
      if (result?.requiresConfirm) {
        const confirmed = await askOverwriteConfirm(result.confirmMessage);
        if (!confirmed) return;
        result = await BiliLoader.api.installPluginFromRemote(payload, { allowOverwrite: true });
      }
      await refreshPlugins();
      Toast.show({ content: `已${result.updated ? "更新" : "安装"}「${result.name}」v${result.version}` });
    } catch (error) {
      Toast.show({ content: `安装失败：${error.message || error}`, duration: 3500 });
    } finally {
      state.installingItemKey = null;
    }
  }

  function switchSubTab(tab) {
    state.activeSubTab = tab;
    if (tab === "registry") {
      ensureRegistriesLoaded();
    }
  }

  function renderSortDropdown({ value, options, onChange, title = "排序方式" }) {
    const current = options.find((opt) => opt.value === value) || options[0];
    return h(VDropdown, {
      placement: "bottom-end",
      trigger: "click",
      clickHide: true,
      offset: 8,
    }, {
      default: () => h("button", {
        type: "button",
        title,
        class: "vui_button dropdown_select--button bl-plugins-sort-btn p_relative fs_4 text_ellipsis text_left",
      }, [
        current.label,
        h("svg", {
          xmlns: "http://www.w3.org/2000/svg",
          viewBox: "0 0 1024 1024",
          class: "dropdown_select--button--icon rotate_90 p_absolute",
          innerHTML: SORT_ARROW_ICON,
        }),
      ]),
      content: () => h("div", { class: "dropdown_select--content settings-dropdown" },
        options.map((opt, idx) => h("div", {
          key: opt.value,
          class: [
            "dropdown_select--option",
            "cs_pointer",
            opt.value === value && "is-active",
            idx > 0 && "mt_xs",
          ],
          onClick: () => onChange(opt.value),
        }, [
          h("div", { class: "dropdown_select--option-title" }, opt.label),
        ]))
      ),
    });
  }

  function renderFilterRow(chips, activeValue, onSelect, summaryText) {
    return h("div", { class: "bl-plugins-filter-row" }, [
      h("div", { class: "bl-plugins-filter-chips" }, chips.map((chip) => h("div", {
        key: chip.value,
        role: "button",
        tabindex: 0,
        "aria-pressed": activeValue === chip.value,
        class: ["bl-filter-chip", activeValue === chip.value && "is-active"],
        onClick: () => onSelect(chip.value),
        onKeydown: (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect(chip.value);
          }
        },
      }, [
        h("span", null, chip.label),
        typeof chip.count === "number" && h("span", { class: "bl-filter-chip-count" }, String(chip.count)),
      ]))),
      summaryText && h("span", { class: "bl-plugins-filter-summary text3" }, summaryText),
    ]);
  }

  function matchesInstalledFilter(plugin, filter) {
    if (filter === "enabled") return plugin.enabled && !plugin.uninstalled;
    if (filter === "disabled") return !plugin.enabled && !plugin.uninstalled;
    if (filter === "user") return plugin.source === "user" && !plugin.uninstalled;
    if (filter === "builtin") return plugin.source === "builtin";
    if (filter === "updatable") return Boolean(state.updates[plugin.id]?.hasUpdate) && !plugin.uninstalled;
    if (filter === "issue") return Boolean(plugin.error || plugin.missingDependencies?.length > 0);
    return true;
  }

  function sortInstalledPlugins(list, sortBy) {
    const copy = [...list];
    copy.sort((left, right) => {
      if (sortBy === "name-asc") {
        return compareNames(left.name, right.name);
      }
      if (sortBy === "name-desc") {
        return compareNames(right.name, left.name);
      }
      if (sortBy === "status") {
        const leftEnabled = left.enabled && !left.uninstalled;
        const rightEnabled = right.enabled && !right.uninstalled;
        if (leftEnabled !== rightEnabled) return leftEnabled ? -1 : 1;
        return compareNames(left.name, right.name);
      }
      if (sortBy === "installed-desc") {
        const diff = getInstalledTimestamp(right) - getInstalledTimestamp(left);
        if (diff !== 0) return diff;
        if (left.source !== right.source) return left.source === "user" ? -1 : 1;
        return compareNames(left.name, right.name);
      }
      const leftUpdatable = Boolean(state.updates[left.id]?.hasUpdate);
      const rightUpdatable = Boolean(state.updates[right.id]?.hasUpdate);
      if (leftUpdatable !== rightUpdatable) return leftUpdatable ? -1 : 1;
      if (left.uninstalled !== right.uninstalled) return left.uninstalled ? -1 : 1;
      if (left.source !== right.source) return left.source === "user" ? -1 : 1;
      return compareNames(left.name, right.name);
    });
    return copy;
  }

  function getRegistryItemStatus(item, installedById) {
    const installed = item.id ? installedById[item.id] : null;
    const hasUpdate = Boolean(installed && item.version && isNewerVersion(installed.version, item.version));
    return { installed, hasUpdate };
  }

  function matchesRegistryFilter(item, filter, installedById) {
    if (filter === "all") return true;
    const { installed, hasUpdate } = getRegistryItemStatus(item, installedById);
    if (filter === "not-installed") return !installed;
    if (filter === "installed") return Boolean(installed);
    if (filter === "updatable") return hasUpdate;
    return true;
  }

  function sortRegistryItems(items, sortBy, installedById) {
    if (sortBy === "default") return items;
    const copy = [...items];
    copy.sort((left, right) => {
      if (sortBy === "name-asc") return compareNames(left.name, right.name);
      if (sortBy === "name-desc") return compareNames(right.name, left.name);
      if (sortBy === "updatable-first") {
        const rank = (item) => {
          const { installed, hasUpdate } = getRegistryItemStatus(item, installedById);
          if (hasUpdate) return 0;
          if (!installed) return 1;
          return 2;
        };
        const diff = rank(left) - rank(right);
        if (diff !== 0) return diff;
        return compareNames(left.name, right.name);
      }
      return 0;
    });
    return copy;
  }

  function renderPluginCard(plugin) {
    const updateInfo = state.updates[plugin.id];
    const isUpdating = Boolean(state.updatingIds[plugin.id]);
    const isToggling = Boolean(state.togglingIds[plugin.id]);
    const metaParts = [plugin.id];
    if (plugin.author?.name) metaParts.push(plugin.author.name);
    if (plugin.installSource?.owner && plugin.installSource?.repo) {
      metaParts.push(`${plugin.installSource.owner}/${plugin.installSource.repo}`);
    }

    const homepageUrl = toSafeHttpUrl(plugin.homepage || plugin.installSource?.repoUrl);

    return h("div", {
      key: plugin.id,
      class: [
        "bl-plugin-card",
        (!plugin.enabled || plugin.uninstalled) && "is-disabled",
      ],
    }, [
      h("div", { class: "bl-plugin-card-check" }, [
        h(VCheckbox, {
          theme: "pink",
          size: "large",
          disabled: plugin.uninstalled || isToggling,
          modelValue: plugin.enabled,
          "onUpdate:modelValue": (val) => handleTogglePlugin(plugin, val),
        }),
      ]),
      h("div", { class: "bl-plugin-card-body" }, [
        h("div", { class: "bl-plugin-title-row" }, [
          h("span", { class: "bl-plugin-name text1" }, plugin.name),
          h("span", { class: "bl-plugin-version text3" }, `v${String(plugin.version || "0.0.0").replace(/^v/i, "")}`),
          h("span", { class: "bl-plugin-tag" }, formatSourceBadge(plugin)),
          plugin.uninstalled && h("span", { class: "bl-plugin-tag is-warn" }, "已卸载 · 重启生效"),
          !plugin.uninstalled && plugin.pendingRestart && h("span", { class: "bl-plugin-tag is-warn" }, "重启生效"),
          plugin.error && h("span", { class: "bl-plugin-tag is-error" }, "加载失败"),
        ]),
        plugin.description && h("p", { class: "bl-plugin-desc text2" }, plugin.description),
        h("div", { class: "bl-plugin-meta text3" }, [
          h("span", null, metaParts.join(" · ")),
          homepageUrl && h("a", {
            class: "bl-plugin-link",
            href: "javascript:void(0)",
            onClick: () => BiliLoader.api.openExternal(homepageUrl),
          }, "主页"),
        ]),
        plugin.missingDependencies?.length > 0 && h("p", { class: "bl-plugin-notice is-warn" },
          `缺少或已禁用依赖：${plugin.missingDependencies.join("、")}`),
        plugin.error && h("p", { class: "bl-plugin-notice is-error" },
          `加载错误：${plugin.error}`),
        updateInfo?.error && h("p", { class: "bl-plugin-notice is-warn" },
          `检查更新失败：${updateInfo.error}`),
      ]),
      h("div", { class: "bl-plugin-card-actions" }, [
        updateInfo?.hasUpdate && !plugin.uninstalled && h(VButton, {
          text: isUpdating ? "更新中..." : `更新 ${updateInfo.latestVersion}`,
          size: "small",
          type: "pink",
          disabled: isUpdating,
          onClick: () => handleUpdatePlugin(plugin),
        }),
        !plugin.uninstalled && h(VButton, {
          text: "目录",
          size: "small",
          onClick: () => BiliLoader.api.openPluginFolder(plugin.id).catch((err) => {
            Toast.show({ content: err.message || "打开目录失败" });
          }),
        }),
        plugin.source === "user" && !plugin.uninstalled && h(VButton, {
          text: plugin.overridesBuiltin ? "恢复内置" : "卸载",
          size: "small",
          type: "danger",
          plain: true,
          onClick: () => handleUninstall(plugin),
        }),
      ]),
    ]);
  }

  function renderInstalledPane() {
    if (state.loading) {
      return h("p", { class: "b_text text3 fs_5 mt_md" }, "正在读取插件列表...");
    }
    if (state.error) {
      return h("div", { class: "bl-install-status is-error mt_md" }, `读取插件列表失败：${state.error}`);
    }
    if (state.plugins.length === 0) {
      return h("div", { class: "bl-install-empty text3" }, "当前没有已安装的插件，可点击右上角「安装插件」或切换到「插件源」安装。");
    }

    const counts = {
      all: state.plugins.length,
      enabled: 0,
      disabled: 0,
      user: 0,
      builtin: 0,
      updatable: 0,
      issue: 0,
    };
    for (const plugin of state.plugins) {
      if (matchesInstalledFilter(plugin, "enabled")) counts.enabled += 1;
      if (matchesInstalledFilter(plugin, "disabled")) counts.disabled += 1;
      if (matchesInstalledFilter(plugin, "user")) counts.user += 1;
      if (matchesInstalledFilter(plugin, "builtin")) counts.builtin += 1;
      if (matchesInstalledFilter(plugin, "updatable")) counts.updatable += 1;
      if (matchesInstalledFilter(plugin, "issue")) counts.issue += 1;
    }

    const filterChips = [
      { label: "全部", value: "all", count: counts.all },
      { label: "已启用", value: "enabled", count: counts.enabled },
      { label: "已禁用", value: "disabled", count: counts.disabled },
      { label: "用户安装", value: "user", count: counts.user },
      { label: "内置", value: "builtin", count: counts.builtin },
    ];
    if (counts.updatable > 0 || state.installedFilter === "updatable") {
      filterChips.push({ label: "可更新", value: "updatable", count: counts.updatable });
    }
    if (counts.issue > 0 || state.installedFilter === "issue") {
      filterChips.push({ label: "异常", value: "issue", count: counts.issue });
    }

    const query = state.installedQuery.trim().toLowerCase();
    const filtered = sortInstalledPlugins(state.plugins.filter((plugin) => {
      if (!matchesInstalledFilter(plugin, state.installedFilter)) return false;
      if (!query) return true;
      return (plugin.name || "").toLowerCase().includes(query)
        || (plugin.id || "").toLowerCase().includes(query)
        || (plugin.description || "").toLowerCase().includes(query)
        || (plugin.author?.name || "").toLowerCase().includes(query);
    }), state.installedSort);

    const isFiltered = Boolean(query) || state.installedFilter !== "all";

    return h("div", { class: "bl-plugins-pane" }, [
      h("div", { class: "bl-plugins-search-row" }, [
        h("div", { class: "bl-text-input", style: "flex: 1;" }, [
          h(VInput, {
            size: "middle",
            placeholder: "搜索已安装插件（名称、ID、描述）...",
            modelValue: state.installedQuery,
            "onUpdate:modelValue": (val) => {
              state.installedQuery = val;
            },
          }),
        ]),
        renderSortDropdown({
          value: state.installedSort,
          options: INSTALLED_SORT_OPTIONS,
          onChange: (val) => {
            state.installedSort = val;
          },
        }),
      ]),
      renderFilterRow(
        filterChips,
        state.installedFilter,
        (val) => {
          state.installedFilter = val;
        },
        isFiltered ? `显示 ${filtered.length} / ${state.plugins.length}` : null
      ),
      filtered.length === 0
        ? h("div", { class: "bl-install-empty text3" }, [
            h("p", { style: "margin: 0;" }, "没有符合条件的已安装插件"),
            isFiltered && h("div", { class: "mt_sm" }, [
              h(VButton, {
                text: "重置筛选",
                size: "small",
                onClick: () => {
                  state.installedQuery = "";
                  state.installedFilter = "all";
                },
              }),
            ]),
          ])
        : h("div", { class: "bl-plugin-list" }, filtered.map(renderPluginCard)),
    ]);
  }

  function renderAddRegistryBox({ emptyMode = false } = {}) {
    return h("div", { class: ["bl-add-registry-box", emptyMode && "is-empty"] }, [
      emptyMode && h("p", { class: "b_text text1 fs_4 bl-install-label" }, "添加插件源"),
      h("p", { class: "b_text text3 fs_5 bl-install-hint" },
        "输入插件源 JSON 地址（需包含 plugins 数组，每项提供 name 及 downloadUrl 或 repository）。"),
      h("div", { class: "bl-install-input-row" }, [
        h("div", { class: "bl-text-input bl-install-input-wrap" }, [
          h(VInput, {
            size: "middle",
            disabled: state.addingRegistry,
            placeholder: "输入插件源 JSON 地址（https://.../plugins.json）",
            modelValue: state.newRegistryInput,
            "onUpdate:modelValue": (val) => {
              state.newRegistryInput = val;
            },
            onKeydown: (event) => {
              if (event.key === "Enter") handleAddRegistry();
            },
          }),
        ]),
        h(VButton, {
          text: state.addingRegistry ? "添加中..." : "添加",
          type: "pink",
          disabled: state.addingRegistry || !state.newRegistryInput.trim(),
          onClick: handleAddRegistry,
        }),
        !emptyMode && h(VButton, {
          text: "取消",
          disabled: state.addingRegistry,
          onClick: () => {
            state.showAddRegistry = false;
            state.addRegistryError = null;
          },
        }),
      ]),
      state.addRegistryError && h("div", { class: "bl-install-status is-error" }, state.addRegistryError),
    ]);
  }

  function renderRegistryPluginRow(item, installedById) {
    const itemKey = `${item.registryUrl || ""}:${item.id || item.downloadUrl || item.repository || item.name}`;
    const installed = item.id ? installedById[item.id] : null;
    const hasUpdate = Boolean(installed && item.version && isNewerVersion(installed.version, item.version));
    const isBusy = state.installingItemKey === (item.id || item.downloadUrl || item.repository || item.name);
    const actionText = isBusy
      ? "处理中..."
      : (hasUpdate ? "更新" : (installed ? "重装" : "安装"));

    const metaParts = [];
    if (item.id) metaParts.push(item.id);
    if (item.author?.name) metaParts.push(item.author.name);
    if (installed && !hasUpdate) metaParts.push(`已安装 v${installed.version}`);
    if (installed && hasUpdate) metaParts.push(`当前 v${installed.version}`);

    return h("div", { key: itemKey, class: "bl-provider-item" }, [
      h("div", { class: "bl-registry-card-main" }, [
        h("div", { class: "bl-plugin-title-row" }, [
          h("span", { class: "bl-plugin-name text1" }, item.name),
          item.version && h("span", { class: "bl-plugin-version text3" }, `v${item.version.replace(/^v/i, "")}`),
          installed && !hasUpdate && h("span", { class: "bl-plugin-tag" }, "已安装"),
          hasUpdate && h("span", { class: "bl-plugin-tag is-warn" }, "可更新"),
        ]),
        item.description && h("p", { class: "bl-plugin-desc text2" }, item.description),
        (() => {
          const safeHomepage = toSafeHttpUrl(item.homepage);
          return (metaParts.length > 0 || safeHomepage) && h("div", { class: "bl-plugin-meta text3" }, [
            metaParts.length > 0 ? h("span", null, metaParts.join(" · ")) : null,
            safeHomepage && h("a", {
              class: "bl-plugin-link",
              href: "javascript:void(0)",
              onClick: () => BiliLoader.api.openExternal(safeHomepage),
            }, "主页"),
          ]);
        })(),
      ]),
      h("div", { class: "bl-registry-card-actions" }, [
        h(VButton, {
          text: actionText,
          size: "small",
          type: (!installed || hasUpdate) ? "pink" : undefined,
          disabled: Boolean(state.installingItemKey),
          onClick: () => handleInstallRegistryItem(item),
        }),
      ]),
    ]);
  }

  function renderProviderSection(url, installedById, query, filter, sortBy) {
    const entry = state.registryStates[url] || { loading: false, error: null, data: null };
    const plugins = entry.data?.plugins || [];
    const isFiltered = Boolean(query) || filter !== "all";
    const filtered = sortRegistryItems(plugins.filter((item) => {
      if (!matchesRegistryFilter(item, filter, installedById)) return false;
      if (!query) return true;
      return (item.name || "").toLowerCase().includes(query)
          || (item.id || "").toLowerCase().includes(query)
          || (item.description || "").toLowerCase().includes(query)
        || (item.author?.name || "").toLowerCase().includes(query);
    }), sortBy, installedById);

    if (isFiltered && !entry.loading && !entry.error && entry.data && filtered.length === 0) {
      return null;
    }

    const expanded = isFiltered ? true : Boolean(state.expandedRegistries[url]);
    const displayName = entry.data?.name || formatRegistryUrl(url);
    const badgeText = entry.loading
      ? "加载中..."
      : entry.error
        ? "加载失败"
        : isFiltered
          ? `${filtered.length} / ${plugins.length} 个`
          : `${plugins.length} 个插件`;

    return h("div", { key: url, class: ["bl-provider-section", expanded && "is-expanded"] }, [
      h("div", {
        class: "bl-provider-header",
        role: "button",
        tabindex: 0,
        "aria-expanded": expanded,
        onClick: () => toggleRegistryExpanded(url),
        onKeydown: (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggleRegistryExpanded(url);
          }
        },
      }, [
        h("div", { class: "bl-provider-header-left" }, [
          renderChevron(expanded),
          h("div", { class: "bl-provider-info" }, [
            h("div", { class: "bl-plugin-title-row" }, [
              h("span", { class: "bl-provider-name text1" }, displayName),
              h("span", { class: ["bl-plugin-tag", entry.error && "is-error"] }, badgeText),
            ]),
            h("span", { class: "bl-provider-url text3", title: url }, formatRegistryUrl(url)),
          ]),
        ]),
        h("div", {
          class: "bl-provider-header-actions",
          onClick: (event) => event.stopPropagation(),
        }, [
          h(VButton, {
            text: entry.loading ? "刷新中..." : "刷新",
            size: "small",
            disabled: entry.loading,
            onClick: () => loadRegistry(url),
          }),
          h(VButton, {
            text: "移除",
            size: "small",
            type: "danger",
            plain: true,
            onClick: () => handleRemoveRegistry(url),
          }),
        ]),
      ]),
      expanded && h("div", { class: "bl-provider-body" }, entry.loading
        ? [h("div", { class: "bl-provider-message text3" }, "正在加载插件列表...")]
        : entry.error
          ? [h("div", { class: "bl-provider-error-row" }, [
              h("span", { class: "bl-plugin-notice is-error", style: "margin: 0;" }, entry.error),
              h(VButton, {
                text: "重试",
                size: "small",
                onClick: () => loadRegistry(url),
              }),
            ])]
          : filtered.length === 0
            ? [h("div", { class: "bl-provider-message text3" }, "该插件源暂无可用插件")]
            : filtered.map((item) => renderRegistryPluginRow(item, installedById))),
    ]);
  }

  function renderRegistryPane() {
    if (state.registries.length === 0) {
      return h("div", { class: "bl-plugins-pane" }, [
        renderAddRegistryBox({ emptyMode: true }),
      ]);
    }

    const query = state.registryQuery.trim().toLowerCase();
    const installedById = buildInstalledIndex(state.plugins);
    const anyLoading = state.registries.some((url) => state.registryStates[url]?.loading);

    const allRegistryItems = [];
    for (const url of state.registries) {
      const list = state.registryStates[url]?.data?.plugins;
      if (Array.isArray(list)) allRegistryItems.push(...list);
    }
    const regCounts = {
      all: allRegistryItems.length,
      notInstalled: 0,
      installed: 0,
      updatable: 0,
    };
    for (const item of allRegistryItems) {
      const { installed, hasUpdate } = getRegistryItemStatus(item, installedById);
      if (!installed) regCounts.notInstalled += 1;
      else regCounts.installed += 1;
      if (hasUpdate) regCounts.updatable += 1;
    }
    const regFilterChips = [
      { label: "全部", value: "all", count: regCounts.all },
      { label: "未安装", value: "not-installed", count: regCounts.notInstalled },
      { label: "已安装", value: "installed", count: regCounts.installed },
    ];
    if (regCounts.updatable > 0 || state.registryFilter === "updatable") {
      regFilterChips.push({ label: "可更新", value: "updatable", count: regCounts.updatable });
    }

    const sections = state.registries
      .map((url) => renderProviderSection(url, installedById, query, state.registryFilter, state.registrySort))
      .filter(Boolean);
    const isFiltered = Boolean(query) || state.registryFilter !== "all";

    return h("div", { class: "bl-plugins-pane" }, [
      h("div", { class: "bl-plugins-search-row" }, [
        h("div", { class: "bl-text-input", style: "flex: 1;" }, [
          h(VInput, {
            size: "middle",
            placeholder: "在已添加的插件源中搜索插件...",
            modelValue: state.registryQuery,
            "onUpdate:modelValue": (val) => {
              state.registryQuery = val;
            },
          }),
        ]),
        renderSortDropdown({
          value: state.registrySort,
          options: REGISTRY_SORT_OPTIONS,
          onChange: (val) => {
            state.registrySort = val;
          },
        }),
        h(VButton, {
          text: state.showAddRegistry ? "收起添加" : "添加插件源",
          onClick: () => {
            state.showAddRegistry = !state.showAddRegistry;
            state.addRegistryError = null;
          },
        }),
        h(VButton, {
          text: anyLoading ? "刷新中..." : "刷新全部",
          disabled: anyLoading,
          onClick: refreshAllRegistries,
        }),
      ]),
      renderFilterRow(
        regFilterChips,
        state.registryFilter,
        (val) => {
          state.registryFilter = val;
        },
        null
      ),
      state.showAddRegistry && renderAddRegistryBox({ emptyMode: false }),
      sections.length === 0
        ? h("div", { class: "bl-install-empty text3" }, [
            h("p", { style: "margin: 0;" }, "没有符合条件的插件"),
            isFiltered && h("div", { class: "mt_sm" }, [
              h(VButton, {
                text: "重置筛选",
                size: "small",
                onClick: () => {
                  state.registryQuery = "";
                  state.registryFilter = "all";
                },
              }),
            ]),
          ])
        : h("div", { class: "bl-provider-list" }, sections),
    ]);
  }
  const PluginsTabView = {
    setup() {
      refreshPlugins();
      return () => {
        const hasPendingRestart = state.plugins.some((plugin) => plugin.pendingRestart);
        const hasUpdatable = state.plugins.some((plugin) => plugin.canCheckUpdate);
        const installedCount = state.plugins.filter((plugin) => !plugin.uninstalled).length;

        return h("div", { class: "bl-plugins-page" }, [
          h("div", { class: "bl-plugins-header" }, [
            h("div", { class: "bl-segmented", role: "tablist" }, [
              h("div", {
                role: "tab",
                tabindex: 0,
                "aria-selected": state.activeSubTab === "installed",
                class: ["bl-segmented-item", state.activeSubTab === "installed" && "is-active"],
                onClick: () => switchSubTab("installed"),
                onKeydown: (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    switchSubTab("installed");
                  }
                },
              }, [
                h("span", null, "已安装"),
                !state.loading && h("span", { class: "bl-segmented-count" }, String(installedCount)),
              ]),
              h("div", {
                role: "tab",
                tabindex: 0,
                "aria-selected": state.activeSubTab === "registry",
                class: ["bl-segmented-item", state.activeSubTab === "registry" && "is-active"],
                onClick: () => switchSubTab("registry"),
                onKeydown: (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    switchSubTab("registry");
                  }
                },
              }, [
                h("span", null, "插件源"),
                state.registries.length > 0 && h("span", { class: "bl-segmented-count" }, String(state.registries.length)),
              ]),
            ]),
            h("div", { class: "bl-plugins-header-actions" }, [
              h(VButton, {
                text: "安装插件",
                type: "pink",
                onClick: () => showPluginInstallDialog({ onInstalled: refreshPlugins }),
              }),
              h(VButton, {
                text: state.checkingUpdates ? "检查中..." : "检查更新",
                disabled: state.checkingUpdates || !hasUpdatable,
                onClick: handleCheckUpdates,
              }),
              h(VButton, {
                text: "打开目录",
                onClick: () => BiliLoader.api.openPluginFolder().catch((err) => {
                  Toast.show({ content: err.message || "打开目录失败" });
                }),
              }),
            ]),
          ]),
          !state.globalEnabled && h("div", { class: "bl-plugin-banner" }, [
            h("div", { class: "bl-plugin-banner-main" }, [
              renderInfoIcon(),
              h("span", { class: "text2" }, "已关闭全局「启用插件」开关，当前不会加载任何插件。"),
            ]),
          ]),
          hasPendingRestart && h("div", { class: "bl-plugin-banner is-restart" }, [
            h("div", { class: "bl-plugin-banner-main" }, [
              renderInfoIcon(),
              h("span", { class: "text1" }, "插件变更需重启客户端后生效"),
            ]),
            h(VButton, {
              text: "立即重启",
              size: "small",
              type: "pink",
              plain: true,
              onClick: () => BiliLoader.api.relaunch(),
            }),
          ]),
          state.activeSubTab === "installed" ? renderInstalledPane() : renderRegistryPane(),
        ]);
      };
    },
  };

  render(h(PluginsTabView), container);
  return { refreshPlugins, syncConfig };
}
