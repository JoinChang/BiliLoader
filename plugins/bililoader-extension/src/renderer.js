import { sleepSetting } from "./modules/sleep/settings.js";
import { visibilitySettings } from "./modules/visibility/settings.js";
import { mountContextMenu } from "./modules/feed-filter/menu.js";
import { feedFilterSettings } from "./modules/feed-filter/settings.js";
import { mountAvNumbers, avNumberSetting } from "./modules/bv2av/renderer.js";
import { mountShareCleanup, shareSetting } from "./modules/share.js";
import { playerAdSetting } from "./modules/player-ad/settings.js";
import { stealthSetting } from "./modules/stealth/settings.js";
import { cdnSettings } from "./modules/custom-cdn/settings.js";

export function onPageLoaded(url, ctx) {
  if (url.includes("#/page/home/recommends")) {
    mountContextMenu(ctx);
  }
  if (url.includes("/player.html")) {
    mountShareCleanup(ctx);
    mountAvNumbers(ctx);
  }
}

export function onSettingsPageLoaded(view, ctx) {
  const visibility = visibilitySettings(view, ctx);
  const cdn = cdnSettings(view, ctx);

  view.createSettingsItem({
    id: "bl-general-item",
    name: "通用",
    children: [sleepSetting(view, ctx)],
  });
  view.createSettingsItem({
    id: "bl-home-item",
    name: "首页",
    children: [visibility.home, ...feedFilterSettings(view, ctx)],
  });
  view.createSettingsItem({
    id: "bl-sidebar-item",
    name: "侧边栏",
    children: visibility.sidebar,
  });
  view.createSettingsItem({
    id: "bl-video-item",
    name: "视频",
    children: [
      avNumberSetting(view, ctx),
      shareSetting(view, ctx),
      playerAdSetting(view, ctx),
      ...cdn.video,
    ],
  });
  view.createSettingsItem({
    id: "bl-live-item",
    name: "直播",
    children: [stealthSetting(view, ctx), ...cdn.live],
  });
}
