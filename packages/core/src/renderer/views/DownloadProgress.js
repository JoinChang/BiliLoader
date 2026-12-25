const stages = {
  resolving: "正在核对插件来源和版本",
  downloading: "正在下载插件",
  extracting: "正在解压插件包",
  verifying: "正在校验插件清单",
  confirming: "等待确认安装",
  installing: "正在安装插件",
};

function formatBytes(value) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

export function renderDownloadProgress(progress, label = stages[progress.phase]) {
  const { h } = Vue;
  const { phase, percent, receivedBytes, totalBytes } = progress;
  const downloading = phase === "downloading";
  const indeterminate = downloading && percent == null;
  let sizeText;
  if (downloading && totalBytes) sizeText = `${formatBytes(receivedBytes)} / ${formatBytes(totalBytes)}`;
  else if (receivedBytes) sizeText = "已下载 " + formatBytes(receivedBytes);
  else if (downloading) sizeText = "正在连接下载服务器...";
  return h("div", { class: "bl-update-progress", role: "status" }, [
    h("div", { class: "bl-update-progress-head" }, [
      h("span", { class: "text2" }, label),
      percent != null && h("span", { class: "bl-update-progress-pct" }, `${percent}%`),
    ]),
    (downloading || totalBytes) && h("div", { class: "bl-update-progress-track" }, [
      h("div", {
        class: ["bl-update-progress-fill", indeterminate && "is-indeterminate"],
        style: indeterminate ? undefined : { width: `${downloading ? percent : 100}%` },
      }),
    ]),
    sizeText && h("p", { class: "bl-update-progress-meta text3" }, sizeText),
  ]);
}
