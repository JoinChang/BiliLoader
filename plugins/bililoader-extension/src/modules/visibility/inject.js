(() => {
  if (window.__bililoader_visibility) return;

  // 不可隐藏的侧边栏项
  const SIDEBAR_PAGE_EXCLUDE = ["首页"];
  const SIDEBAR_BUTTON_EXCLUDE = ["消息", "主题", "设置"];

  function getSidebarPages() {
    const wrap = document.querySelector(".app_sidebar--pages-wrap");
    if (!wrap) return [];
    return Array.from(wrap.querySelectorAll(":scope > li.pages-item")).map(el => {
      const a = el.querySelector("a");
      const label = el.textContent?.trim();
      const href = a?.getAttribute("href");
      return { label, value: href, el };
    }).filter(item => item.label && !SIDEBAR_PAGE_EXCLUDE.includes(item.label));
  }

  function getSidebarButtons() {
    const wrap = document.querySelector(".app_sidebar--settings");
    if (!wrap) return [];
    return Array.from(wrap.querySelectorAll(":scope > li.settings-item")).map(el => {
      const title = el.getAttribute("title") || el.querySelector("[title]")?.getAttribute("title");
      return { label: title, value: title, el };
    }).filter(item => item.label && !SIDEBAR_BUTTON_EXCLUDE.includes(item.label));
  }

  const HOME_TABS = [
    { label: "直播", value: "直播" },
    { label: "热门", value: "热门" },
    { label: "追番", value: "追番" },
    { label: "影视", value: "影视" },
  ];

  // 只撤销自己隐藏的元素，保留客户端原有的显示状态。
  function setHidden(el, hidden) {
    if (hidden) {
      if (!el.hasAttribute("data-bl-hidden")) el.dataset.blHidden = el.style.display;
      el.style.display = "none";
    } else if (el.hasAttribute("data-bl-hidden")) {
      el.style.display = el.dataset.blHidden;
      delete el.dataset.blHidden;
    }
  }

  function apply() {
    const pages = ctx.config.get("hide-sidebar-pages") || [];
    const buttons = ctx.config.get("hide-sidebar-buttons") || [];
    for (const { el, value } of getSidebarPages()) setHidden(el, pages.includes(value));
    for (const { el, value } of getSidebarButtons()) setHidden(el, buttons.includes(value));

    const hidden = ctx.config.get("hide-home-tabs") || [];
    for (const nav of document.querySelectorAll(".app_home .vui_tabs--nav")) {
      const items = Array.from(nav.querySelectorAll(":scope > .vui_tabs--nav-item"));
      const recommend = items.find(el => el.textContent.trim() === "推荐");
      if (!recommend) continue;
      for (const el of items) {
        setHidden(el, el !== recommend && hidden.includes(el.textContent.trim()));
      }
      const tabs = nav.closest(".vui_tabs");
      if (tabs) setHidden(tabs, HOME_TABS.every(item => hidden.includes(item.value)));
      if (nav.querySelector(".vui_tabs--nav-item-active[data-bl-hidden]")) recommend.click();
    }
  }

  window.__bililoader_visibility = { getSidebarPages, getSidebarButtons, HOME_TABS };

  // 在浏览器绘制前处理新挂载的导航。信息流卡片更新时跳过整页扫描。
  const targets = ".app_sidebar--pages-wrap, .app_sidebar--settings, .app_home .vui_tabs--nav";
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.target.closest?.(targets)) return apply();
      for (const node of record.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE && (node.matches(targets) || node.querySelector(targets))) {
          return apply();
        }
      }
    }
  });
  observer.observe(document, { childList: true, subtree: true });
  ctx.config.onChange(key => {
    if (key === "hide-sidebar-pages" || key === "hide-sidebar-buttons" || key === "hide-home-tabs") apply();
  });
  apply();
})();
