// 直播 CDN 线路

const MEDIA_PATTERNS = [
  "*://*.bilivideo.com/*",
  "*://*.bilivideo.cn/*",
];

exports.register = ({ webRequest, config }) => {
  webRequest.addRule({
    enabled: () => !!config.get("custom-cdn-live"),
    patterns: MEDIA_PATTERNS,
    handler: (details) => {
      const url = new URL(details.url);
      if (!url.pathname.includes("/live-bvc/")) return;

      const target = config.get("custom-cdn-live");
      if (!target || url.hostname === target) return;

      url.protocol = "https:";
      url.hostname = target;
      url.port = "";
      return { redirectURL: url.toString() };
    },
  });
};
