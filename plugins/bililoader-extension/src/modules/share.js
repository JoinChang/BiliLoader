const TRACKING_PARAMS = ["vd_source", "spm_id_from", "from_spmid", "from"];

function cleanBiliUrl(text) {
  return text.replace(/(https?:\/\/www\.bilibili\.com\/video\/[^\s?#]+)\?([^\s#]*)/g, (match, base, query) => {
    const params = new URLSearchParams(query);
    if (!TRACKING_PARAMS.some(key => params.has(key))) return match;
    for (const key of TRACKING_PARAMS) params.delete(key);
    const cleaned = params.toString();
    return cleaned ? base + "?" + cleaned : base;
  });
}

export function mountShareCleanup({ config, signal }) {
  // 客户端通过选中分享文本再复制。只修改这次复制的数据，保留原选区。
  document.addEventListener("copy", event => {
    if (event.defaultPrevented || !event.clipboardData || !config.get("clean-share-url")) return;
    const text = window.getSelection().toString();
    const cleaned = cleanBiliUrl(text);
    if (cleaned === text) return;
    event.clipboardData.setData("text/plain", cleaned);
    event.preventDefault();
  }, { signal });
}

export function shareSetting(view, { config }) {
  const { Checkbox, Margin } = window.BiliComponents;
  return view.bind(config, "clean-share-url", Checkbox, {
    label: "去除分享链接跟踪参数",
    margin: { marginTop: Margin.XS },
  });
}
