export function playerAdSetting(view, { config }) {
  const { Checkbox, Margin } = window.BiliComponents;
  return view.bind(config, "filter-player-ad", Checkbox, {
    label: "过滤播放器右侧广告",
    margin: { marginTop: Margin.XS },
  });
}
