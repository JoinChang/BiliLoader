if (window === window.top && location.pathname === "/player.html") {
  let adStyle;

  // 广告位和普通推荐是同级节点。按容器隐藏，切换视频时新挂载的广告也会被过滤。
  function applyPlayerAdFilter(enabled) {
    if (enabled) {
      adStyle ??= webFrame.insertCSS(".ugc_right--area > .ad-area { display: none !important; }");
    } else if (adStyle) {
      webFrame.removeInsertedCSS(adStyle);
      adStyle = undefined;
    }
  }

  applyPlayerAdFilter(ctx.config.get("filter-player-ad"));
  ctx.config.onChange(config => applyPlayerAdFilter(config["filter-player-ad"]));
}
