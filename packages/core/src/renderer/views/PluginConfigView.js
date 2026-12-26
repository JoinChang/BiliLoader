import {
  BaseComponent, Button, Checkbox, ConfirmDialog, Margin, Tabs, Title, Toast
} from "../components/index.js";
import { ConfigManager } from "../utils/config.js";
import { createAboutSection } from "./AboutSection.js";
import { mountPluginsView } from "./PluginsView.js";

const CATALOG_MIN_WIDTH = 860;

const PluginConfigPanel = {
  props: {
    items: Array,
  },
  setup(props) {
    const { h, Fragment } = Vue;

    return () => h(Fragment, null, [
      ...props.items.map((item, index) => {
        return h("div", {
          key: item.id,
          class: "settings_content--item",
          "data-bl-section-index": index,
        }, [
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

const SettingsCatalogPanel = {
  props: {
    items: Array,
    activeIndex: Number,
    onSelect: Function,
  },
  setup(props) {
    const { h, Fragment } = Vue;
    return () => h(Fragment, null, props.items.map((item, index) =>
      h("button", {
        key: item.id,
        type: "button",
        class: [
          "settings_catalog--item",
          "text_ellipsis",
          props.activeIndex === index && "active",
        ],
        onClick: () => props.onSelect(index),
      }, [
        h("span", null, item.name),
      ])
    ));
  },
};

export class PluginConfigView {
  constructor(config, signal, relaunch) {
    this.relaunch = relaunch;
    this.signal = signal;
    this.config = config;
    this.settings_wrapper = null;
    this.plugins_wrapper = null;
    this.settings_items = Vue.reactive([]);
    this._catalogState = Vue.reactive({
      activeIndex: 0,
      visible: false,
      narrow: false,
    });
    this._catalogEl = null;
    this._syncCatalogActive = () => {};
    this._pluginsView = null;
    this._aboutSection = null;
  }

  static async createInstance(signal, management, onPluginsStopped) {
    const config = new ConfigManager(management.config);
    let configError;
    try {
      await config.load();
    } catch (error) {
      configError = error;
    }
    if (signal.aborted) {
      config.dispose();
      return null;
    }
    signal.addEventListener("abort", () => config.dispose(), { once: true });

    // 路由先完成，首次打开设置页时客户端可能还在加载组件。
    const page = await new Promise(resolve => {
      const observer = new MutationObserver(check);
      function check() {
        const settings = document.querySelector(".app_settings");
        const active = !signal.aborted && location.hash.startsWith("#/page/settings");
        if (active && (!settings?.querySelector(".header_slot .vui_tabs--nav-item")
          || !settings.querySelector(".settings_content--wrapper"))) return;
        observer.disconnect();
        signal.removeEventListener("abort", check);
        resolve(active ? settings : null);
      }
      observer.observe(document.body, { childList: true, subtree: true });
      signal.addEventListener("abort", check);
      check();
    });
    if (signal.aborted || !page || page.querySelector('[data-bl-tab="BiliLoader"]')) {
      config.dispose();
      return null;
    }

    const header = page.querySelector(".header_slot > div");
    const original = page.querySelector(".settings_content--wrapper");
    const view = new PluginConfigView(config, signal, management.relaunch);
    config.onChange(() => {
      view._pluginsView?.syncConfig();
      view._pluginsView?.refreshPlugins();
      view._aboutSection?.syncConfig();
    });
    view.injectStyle();
    view.initializeSettingsWrapper(original);
    view.initializeCatalog(original);
    view.renderTabs(header, original, !configError);
    view.renderSettingsWrapper();
    if (configError) {
      view.createSettingsItem({
        name: "BiliLoader 配置读取失败",
        children: [
          Vue.h("p", { class: "b_text text2 mt_md" }, configError.message),
          Vue.h("p", { class: "b_text text2 mt_md" }, "请检查配置目录中的 config.json，修复后重启客户端。"),
          new Button({
            text: "打开配置目录",
            onClick: () => management.openProfileFolder().catch(error => Toast.show({ content: error.message })),
          }),
        ],
      });
      return null;
    }
    view._renderPluginSettings();
    view._pluginsView = mountPluginsView(view.plugins_wrapper, { config, management });
    const unsubscribe = onPluginsStopped(() => view._pluginsView.refreshPlugins());
    signal.addEventListener("abort", unsubscribe, { once: true });
    view._aboutSection = createAboutSection(view, management);
    return view;
  }

  injectStyle() {
    const href = "bililoader://root/src/renderer/assets/styles.css";
    if (document.head.querySelector(`link[href="${href}"]`)) return;
    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = href;
    document.head.appendChild(style);
  }

  renderTabs(header, original, showPlugins) {
    const scroller = original.parentElement;
    const scrollPositions = { Settings: 0, BiliLoader: 0, Plugins: 0 };
    let active = "Settings";
    const vnode = new Tabs({
      defaultValue: active,
      tabs: [
        { label: "设置", value: "Settings" },
        { label: "BiliLoader", value: "BiliLoader" },
        ...(showPlugins ? [{ label: "插件", value: "Plugins" }] : []),
      ],
      onTabChange: (tab) => {
        scrollPositions[active] = scroller.scrollTop;
        active = tab;
        original.style.display = tab === "Settings" ? "" : "none";
        this.settings_wrapper.style.display = tab === "BiliLoader" ? "" : "none";
        this.plugins_wrapper.style.display = tab === "Plugins" ? "" : "none";
        scroller.classList.toggle("bl-settings-active", tab !== "Settings");
        scroller.scrollTop = scrollPositions[tab];
        this._setCatalogVisible(tab === "BiliLoader");
      },
    }).renderVNode();
    vnode.appContext = app.__vue_app__._context;
    const originalTabs = [...header.childNodes];
    const display = original.style.display;
    this.signal.addEventListener("abort", () => {
      Vue.render(null, header);
      if (!header.childNodes.length) header.append(...originalTabs);
      original.style.display = display;
      delete original.dataset.blTab;
      scroller.classList.remove("bl-settings-active");
      for (const wrapper of [this.settings_wrapper, this.plugins_wrapper]) {
        Vue.render(null, wrapper);
        wrapper.remove();
      }
    }, { once: true });
    header.replaceChildren();
    Vue.render(vnode, header);
  }

  renderSettingsWrapper() {
    const { h, render } = Vue;
    const vnode = h(PluginConfigPanel, { items: this.settings_items });
    render(vnode, this.settings_wrapper);
  }

  initializeCatalog(original) {
    const scroller = original.parentElement;
    const host = scroller?.parentElement;
    if (!scroller || !host) return;

    host.querySelector(".bl-settings-catalog")?.remove();
    const nav = document.createElement("nav");
    nav.className = "settings_catalog bl-settings-catalog hidden";
    nav.setAttribute("aria-label", "BiliLoader 设置项目录");
    host.appendChild(nav);
    this._catalogEl = nav;

    let lockTimer = null;
    let locked = false;

    const updateCatalogVisibility = () => {
      const show = this._catalogState.visible
        && !this._catalogState.narrow
        && this.settings_items.length > 0;
      nav.classList.toggle("hidden", !show);
      this.settings_wrapper.classList.toggle("settings_content--padding", show);
    };

    const syncActiveFromScroll = () => {
      if (!this._catalogState.visible || locked || this.settings_items.length === 0) return;
      const sections = this.settings_wrapper.querySelectorAll("[data-bl-section-index]");
      if (sections.length === 0) return;

      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8) {
        this._catalogState.activeIndex = sections.length - 1;
        return;
      }

      const scrollerTop = scroller.getBoundingClientRect().top;
      let active = 0;
      for (let idx = 0; idx < sections.length; idx++) {
        const relativeTop = sections[idx].getBoundingClientRect().top - scrollerTop;
        if (relativeTop <= 80) {
          active = idx;
        } else {
          break;
        }
      }
      this._catalogState.activeIndex = active;
    };

    const scrollToSection = (index) => {
      const section = this.settings_wrapper.querySelector(`[data-bl-section-index="${index}"]`);
      if (!section) return;
      this._catalogState.activeIndex = index;
      locked = true;
      clearTimeout(lockTimer);
      lockTimer = setTimeout(() => {
        locked = false;
      }, 500);

      const scrollerTop = scroller.getBoundingClientRect().top;
      const sectionTop = section.getBoundingClientRect().top;
      const targetTop = Math.max(0, scroller.scrollTop + (sectionTop - scrollerTop) - 20);
      scroller.scrollTo({ top: targetTop, behavior: "smooth" });
    };

    const onScroll = () => {
      syncActiveFromScroll();
    };

    const syncNarrow = () => {
      this._catalogState.narrow = host.clientWidth < CATALOG_MIN_WIDTH;
      this.plugins_wrapper.classList.toggle("settings_content--padding", !this._catalogState.narrow);
      updateCatalogVisibility();
    };

    const resizeObserver = new ResizeObserver(syncNarrow);
    resizeObserver.observe(host);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    syncNarrow();

    const { h, render } = Vue;
    const CatalogHost = {
      setup: () => () => h(SettingsCatalogPanel, {
        items: this.settings_items,
        activeIndex: this._catalogState.activeIndex,
        onSelect: scrollToSection,
      }),
    };
    render(h(CatalogHost), nav);

    this._setCatalogVisible = (visible) => {
      this._catalogState.visible = visible;
      updateCatalogVisibility();
      if (visible) {
        requestAnimationFrame(syncActiveFromScroll);
      }
    };
    this._syncCatalogActive = () => {
      updateCatalogVisibility();
      syncActiveFromScroll();
    };

    this.signal.addEventListener("abort", () => {
      clearTimeout(lockTimer);
      scroller.removeEventListener("scroll", onScroll);
      resizeObserver.disconnect();
      render(null, nav);
      nav.remove();
    }, { once: true });
  }

  _setCatalogVisible() {}

  forPlugin(signal) {
    // 共用设置面板和目录，控件订阅和分组随各自插件释放。
    return {
      bind: (config, key, Control, props) => this.bind(config, key, Control, props, signal),
      createSettingsItem: item => this.createSettingsItem(item, signal),
    };
  }

  bind(config, key, Control, { restart, ...props } = {}, signal = this.signal) {
    const control = new Control({
      ...props,
      defaultValue: config.get(key),
      onChange: async value => {
        const saved = await config.set(key, value);
        if (saved && restart && !signal.aborted) {
          await new ConfirmDialog({
            title: "需要重启",
            content: "设置已更改，需要重启客户端才能生效。",
            confirmText: "立即重启",
            cancelText: "稍后",
            onConfirm: () => this.relaunch(),
          }).show();
        }
        return saved;
      },
    });
    const unsubscribe = config.onChange((changed, value) => {
      if (changed === key) control.setValue(value);
    });
    signal.addEventListener("abort", unsubscribe, { once: true });
    return control;
  }

  _renderPluginSettings() {
    this.createSettingsItem({
      id: "bililoader",
      name: "BiliLoader",
      children: [
        this.bind(this.config, "enabled", Checkbox, {
          label: "启用插件", restart: true, margin: { marginTop: Margin.MD },
        }),
        this.bind(this.config, "blockAppUpdate", Checkbox, {
          label: "禁用客户端自动更新", restart: true, margin: { marginTop: Margin.XS },
        }),
        this.bind(this.config, "enableMcpServer", Checkbox, {
          label: "启用 MCP 调试服务器", restart: true, margin: { marginTop: Margin.XS },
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

  createSettingsItem({ id, name, className, children, order = 0 }, signal = this.signal) {
    if (signal.aborted) return;
    const item = { id: id || className || name, name, className, children, order };
    const index = this.settings_items.findIndex(other => other.order > order);
    if (index < 0) this.settings_items.push(item);
    else this.settings_items.splice(index, 0, item);
    signal.addEventListener("abort", () => {
      const current = this.settings_items.indexOf(item);
      if (current >= 0) this.settings_items.splice(current, 1);
      requestAnimationFrame(this._syncCatalogActive);
    }, { once: true });
    this._syncCatalogActive();
  }
}
