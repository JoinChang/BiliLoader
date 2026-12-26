import { dec } from "./index.js";

function showAvNumbers() {
  // 播放器可能同时保留空的占位节点和当前视频的 BV 号。
  for (const element of document.querySelectorAll("span.item.bvid")) {
    const bv = element.textContent.trim();
    if (/^BV1[1-9A-HJ-NP-Za-km-z]{9}$/.test(bv)) {
      element.textContent = `av${dec(bv)}`;
    }
  }
}

export function mountAvNumbers({ config, onDispose }) {
  if (!config.get("bv2av")) return;
  const observer = new MutationObserver(showAvNumbers);
  observer.observe(document.body, { childList: true, characterData: true, subtree: true });
  onDispose(() => observer.disconnect());
  showAvNumbers();
}

export function avNumberSetting(view, { config }) {
  const { Checkbox, Margin } = window.BiliComponents;
  return view.bind(config, "bv2av", Checkbox, {
    label: "显示 AV 号",
    margin: { marginTop: Margin.MD },
  });
}
