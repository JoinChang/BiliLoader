export function stealthSetting(view, { config }) {
  const { Checkbox, FlexRow, Tooltip } = window.BiliComponents;
  return new FlexRow({
    children: [
      view.bind(config, "stealth-live", Checkbox, { label: "隐身进入直播间" }),
      new Tooltip({
        text: "启用后进入直播间将不再上报入场事件，且不会在房间观众中显示。",
        placement: "right",
      }),
    ],
  });
}
