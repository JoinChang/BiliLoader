if (window === window.top && location.pathname === "/player.html") {
  const { mountPlayerAdFilter } = await import("./modules/player-ad/preload.js");
  if (!ctx.signal.aborted) mountPlayerAdFilter(ctx);
}
