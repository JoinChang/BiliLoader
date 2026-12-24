import {
  BaseComponent, Checkbox, Margin, Tabs, Title
} from "../components/index.js";
import { ConfigManager } from "../utils/config.js";
import { createAboutSection } from "./AboutSection.js";
import { mountPluginsView } from "./PluginsView.js";

let unsubscribeGlobalConfig = null;

const PluginConfigPanel = {
  props: {
    items: Array,
  },
  setup(props) {
    const { h, Fragment } = Vue;

    return () => h(Fragment, null, [
      ...props.items.map(item => {
        return h("div", { class: "settings_content--item" }, [
          new Title({
            text: item.name,
            order: 4,
            margin: { marginTop: Margin.ZERO },
          }).renderVNode(),
          ...item.children.map(child => {
            if (child instanceof BaseComponent) {
              return child.renderVNode();
            }
            return child;
          })
        ]);
      })
    ]);
  }
};

export class PluginConfigView {
  constructor(config) {
    this.config = config;
    this.settings_wrapper = null;
    this.plugins_wrapper = null;
    this.settings_items = Vue.reactive([]);
    this._pluginsView = null;
  }

  static async createInstance() {
    const config = new ConfigManager("", {
      enabled: true,
      blockAppUpdate: true,
      enableMcpServer: false,
      mcpDebugPort: 9222,
      disabledPlugins: [],
      pluginRegistries: [],
    });
    await config.load();

    // 路由先完成，首次打开设置页时客户端可能还在加载组件。
    const page = await new Promise(resolve => {
      const observer = new MutationObserver(check);
      function check() {
        const settings = document.querySelector(".app_settings");
        const active = location.hash.startsWith("#/page/settings");
        if (active && (!settings?.querySelector(".header_slot .vui_tabs--nav-item")
          || !settings.querySelector(".settings_content--wrapper"))) return;
        observer.disconnect();
        navigation.removeEventListener("navigatesuccess", check);
        resolve(active ? settings : null);
      }
      observer.observe(document.body, { childList: true, subtree: true });
      navigation.addEventListener("navigatesuccess", check);
      check();
    });
    if (!page || page.querySelector('[data-bl-tab="BiliLoader"]')) return null;

    const header = page.querySelector(".header_slot > div");
    const original = page.querySelector(".settings_content--wrapper");
    const view = new PluginConfigView(config);
    unsubscribeGlobalConfig?.();
    unsubscribeGlobalConfig = BiliLoader.api.onConfigChanged?.((changedId, nextConfig) => {
      if (changedId !== "") return;
      config.applyRemoteConfig(nextConfig);
      view._pluginsView?.syncConfig();
      view._pluginsView?.refreshPlugins();
    }) || null;
    view.injectStyle();
    view.initializeSettingsWrapper(original);
    view.renderTabs(header, original);
    view.renderSettingsWrapper();
    view._renderPluginSettings();
    view._pluginsView = mountPluginsView(view.plugins_wrapper, { config });
    createAboutSection(view);
    return view;
  }

  injectStyle() {
    const href = "local://root/src/renderer/assets/styles.css";
    if (document.head.querySelector(`link[href="${href}"]`)) return;
    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = href;
    document.head.appendChild(style);
  }

  renderTabs(header, original) {
    const scroller = original.parentElement;
    const scrollPositions = { Settings: 0, BiliLoader: 0, Plugins: 0 };
    let active = "Settings";
    const vnode = new Tabs({
      defaultValue: active,
      tabs: [
        { label: "设置", value: "Settings" },
        { label: "BiliLoader", value: "BiliLoader" },
        { label: "插件", value: "Plugins" },
      ],
      onTabChange: (tab) => {
        scrollPositions[active] = scroller.scrollTop;
        active = tab;
        original.style.display = tab === "Settings" ? "" : "none";
        this.settings_wrapper.style.display = tab === "BiliLoader" ? "" : "none";
        this.plugins_wrapper.style.display = tab === "Plugins" ? "" : "none";
        scroller.classList.toggle("bl-settings-active", tab !== "Settings");
        scroller.scrollTop = scrollPositions[tab];
      },
    }).renderVNode();
    vnode.appContext = app.__vue_app__._context;
    header.replaceChildren();
    Vue.render(vnode, header);
  }

  renderSettingsWrapper() {
    const { h, render } = Vue;
    const vnode = h(PluginConfigPanel, { items: this.settings_items });
    render(vnode, this.settings_wrapper);
  }

  _renderPluginSettings() {
    this.createSettingsItem({
      name: "BiliLoader",
      className: "bl-plugin-item",
      children: [
        new Checkbox({
          label: "启用插件",
          defaultValue: this.config.get("enabled"),
          onChange: (value) => this.config.set("enabled", value, { restart: true }),
          margin: { marginTop: Margin.MD },
        }),
        new Checkbox({
          label: "禁用客户端自动更新",
          defaultValue: this.config.get("blockAppUpdate"),
          onChange: (value) => this.config.set("blockAppUpdate", value, { restart: true }),
          margin: { marginTop: Margin.XS },
        }),
        new Checkbox({
          label: "启用 MCP 调试服务器",
          defaultValue: this.config.get("enableMcpServer"),
          onChange: (value) => this.config.set("enableMcpServer", value, { restart: true }),
          margin: { marginTop: Margin.XS },
        }),
      ],
    });

  }

  initializeSettingsWrapper(original) {
    original.dataset.blTab = "Settings";
    const settingsWrapper = original.cloneNode(false);
    settingsWrapper.dataset.blTab = "BiliLoader";
    settingsWrapper.style.display = "none";
    this.settings_wrapper = settingsWrapper;

    const pluginsWrapper = original.cloneNode(false);
    pluginsWrapper.dataset.blTab = "Plugins";
    pluginsWrapper.style.display = "none";
    this.plugins_wrapper = pluginsWrapper;

    original.after(settingsWrapper, pluginsWrapper);
  }

  createSettingsItem({ name, className, children }) {
    const newItem = { name, className, children };

    if (className === "bl-about-item") {
      this.settings_items.push(newItem);
    } else {
      const index = this.settings_items.findIndex(
        item => item.className === "bl-about-item"
      );
      if (index === -1) {
        this.settings_items.push(newItem);
      } else {
        this.settings_items.splice(index, 0, newItem);
      }
    }
  }
}
