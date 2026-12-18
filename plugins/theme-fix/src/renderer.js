function getAppInfoStore() {
  const provides = window.app?.__vue_app__?._context.provides;
  if (!provides) return;
  for (const key of Object.getOwnPropertySymbols(provides)) {
    const store = provides[key]?._s?.get("appInfoStore");
    if (store) return store;
  }
}

function setLegacyTheme(theme) {
  document.documentElement.classList.toggle("bili_dark", theme === "dark");
  const store = getAppInfoStore();
  if (store) store.appTheme = theme;
}

export const onReady = () => {
  if (!window.biliBridgePc) return;

  window.biliBridgePc.addListener("window/updateMainWindowTheme", ({ data }) => setLegacyTheme(data));

  document.addEventListener("click", async (e) => {
    if (!e.target.closest?.(".settings-item.theme")) return;
    const store = getAppInfoStore();
    if (!store) return;
    e.stopImmediatePropagation();
    const next = document.documentElement.classList.contains("bili_dark") ? "light" : "dark";
    // 新版的 appTheme 是计算属性，由原生 config/themeChange 同步。
    if ("mainWindowTheme" in store) {
      await window.biliBridgePc.callNative("config/setTheme", "MainWindowTheme", next);
    } else {
      await window.biliBridgePc.callNative("config/setMainWindowTheme", next);
      setLegacyTheme(next);
    }
  }, true);
};
