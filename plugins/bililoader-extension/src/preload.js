if (window === window.top && location.pathname === "/player.html") {
  const pluginId = "bililoader-extension";
  let adStyle;

  // 广告位和普通推荐是同级节点。按容器隐藏，切换视频时新挂载的广告也会被过滤。
  function applyPlayerAdFilter(config) {
    if (config["filter-player-ad"]) {
      adStyle ??= webFrame.insertCSS(".ugc_right--area > .ad-area { display: none !important; }");
    } else if (adStyle) {
      webFrame.removeInsertedCSS(adStyle);
      adStyle = undefined;
    }
  }

  applyPlayerAdFilter(ipcRenderer.sendSync("BiliLoader.readPluginConfig", pluginId));
  ipcRenderer.on("BiliLoader.configChanged", (_event, id, config) => {
    if (id === pluginId) applyPlayerAdFilter(config);
  });
}
