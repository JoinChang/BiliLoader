// 直播 CDN 线路

const MEDIA_PATTERNS = [
  "*://*.bilivideo.com/*",
  "*://*.bilivideo.cn/*",
];

exports.register = ({ webRequest, readConfig }) => {
  webRequest.addRule({
    enabled: () => !!readConfig()["custom-cdn-live"],
    patterns: MEDIA_PATTERNS,
    handler: (details) => {
      const url = new URL(details.url);
      if (!url.pathname.includes("/live-bvc/")) return;

      const target = readConfig()["custom-cdn-live"];
      if (!target || url.hostname === target) return;

      url.protocol = "https:";
      url.hostname = target;
      url.port = "";
      return { redirectURL: url.toString() };
    },
  });
};
