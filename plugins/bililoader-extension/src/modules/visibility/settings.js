export function visibilitySettings(view, { config }) {
  const { CheckboxGroup } = window.BiliComponents;
  const { HOME_TABS, getSidebarPages, getSidebarButtons } = window.__bililoader_visibility;
  return {
    home: view.bind(config, "hide-home-tabs", CheckboxGroup, {
      label: "隐藏首页标签",
      options: HOME_TABS,
    }),
    sidebar: [
      view.bind(config, "hide-sidebar-pages", CheckboxGroup, {
        label: "隐藏导航页面",
        options: getSidebarPages(),
      }),
      view.bind(config, "hide-sidebar-buttons", CheckboxGroup, {
        label: "隐藏快捷按钮",
        options: getSidebarButtons(),
      }),
    ],
  };
}
