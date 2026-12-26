import { createAdvancedFilterDialog } from "./dialog.js";

export function feedFilterSettings(view, { config, assets, signal, onDispose }) {
  const { Button, Checkbox, FlexRow, Margin } = window.BiliComponents;
  const dialog = createAdvancedFilterDialog(config);
  onDispose(() => dialog.hide());

  const icon = Vue.ref("");
  assets.text("rocket.svg").then(svg => {
    if (!signal.aborted) icon.value = svg;
  }).catch(error => {
    if (!signal.aborted) console.warn("[BiliLoader] 推广视频图标加载失败", error);
  });

  return [
    view.bind(config, "filter-ad", Checkbox, {
      label: "过滤广告",
      margin: { marginTop: Margin.MD },
    }),
    new FlexRow({
      children: [
        view.bind(config, "filter-rocket-ad", Checkbox, { label: "过滤推广视频" }),
        Vue.h(() => icon.value ? Vue.h("span", {
          class: "text3",
          style: "display: inline-flex; flex-shrink: 0;",
          innerHTML: icon.value,
        }) : null),
      ],
      margin: { marginTop: Margin.XS },
    }),
    new Button({
      text: "高级过滤",
      onClick: () => dialog.show(),
      margin: { marginTop: Margin.MD },
    }),
  ];
}
