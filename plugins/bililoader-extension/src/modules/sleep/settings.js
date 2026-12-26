export function sleepSetting(view, { config }) {
  const { Select } = window.BiliComponents;
  return view.bind(config, "fall-asleep-time", Select, {
    label: "客户端自动休眠时间",
    restart: true,
    options: [
      { label: "15 分钟（默认）", value: 900000 },
      { label: "30 分钟", value: 1800000 },
      { label: "1 小时", value: 3600000 },
      { label: "3 小时", value: 10800000 },
      { label: "永不", value: 0 },
    ],
  });
}
