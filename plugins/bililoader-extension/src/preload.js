if (window === window.top && location.pathname === "/player.html") {
  let removeStyle;

  // 广告位和普通推荐是同级节点。按容器隐藏，切换视频时新挂载的广告也会被过滤。
  function applyPlayerAdFilter(enabled) {
    if (enabled) {
      removeStyle ??= ctx.insertCSS(".ugc_right--area > .ad-area { display: none !important; }");
    } else if (removeStyle) {
      removeStyle();
      removeStyle = undefined;
    }
  }

  applyPlayerAdFilter(ctx.config.get("filter-player-ad"));
  ctx.config.onChange((key, value) => {
    if (key === "filter-player-ad") applyPlayerAdFilter(value);
  });
}
