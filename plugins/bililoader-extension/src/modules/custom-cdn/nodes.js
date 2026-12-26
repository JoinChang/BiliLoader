// CDN 节点列表：本地快照（随插件分发）+ 运行时从本项目仓库拉取最新快照
// 快照由 scripts/update-cdn-nodes.mjs 抓取生成，经 GitHub Action 定时更新并提交
const REMOTE_URL = "https://raw.githubusercontent.com/JoinChang/BiliLoader/main/plugins/bililoader-extension/assets/cdn-nodes.json";
const BUNDLED_ASSET = "cdn-nodes.json";
const CACHE_KEY = "bl-custom-cdn-nodes";
const CACHE_TTL = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT = 4000;

function isValidNodeData(data) {
  return !!data && typeof data === "object" && !Array.isArray(data) &&
    Object.values(data).every(v => Array.isArray(v) && v.every(h => typeof h === "string"));
}

function readCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (cached && isValidNodeData(cached.data)) return cached;
  } catch (error) {
    console.warn("[BiliLoader] 读取 CDN 节点缓存失败", error);
  }
  return null;
}

async function fetchRemote(signal) {
  const request = new AbortController();
  const cancel = () => request.abort();
  const timer = setTimeout(cancel, FETCH_TIMEOUT);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const res = await fetch(REMOTE_URL, { cache: "no-store", signal: request.signal });
    if (!res.ok) throw new Error("CDN 节点请求失败，HTTP " + res.status);
    const data = await res.json();
    if (!isValidNodeData(data)) throw new Error("CDN 节点列表格式无效");
    return data;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

let memo = null;

export async function getCdnNodes({ assets, signal }, force) {
  if (memo && !force) return memo;
  const cached = readCache();
  if (!force && cached && Date.now() - cached.time < CACHE_TTL) {
    return (memo = cached.data);
  }

  let nodes;
  try {
    nodes = await fetchRemote(signal);
  } catch (error) {
    // 手动刷新必须反馈本次请求的结果，首次加载才使用已有快照。
    if (signal.aborted || force) throw error;
    if (cached) return (memo = cached.data);
    const bundled = JSON.parse(await assets.text(BUNDLED_ASSET));
    if (!isValidNodeData(bundled)) throw new Error("内置 CDN 节点列表格式无效");
    return (memo = bundled);
  }

  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ time: Date.now(), data: nodes }));
  } catch (error) {
    console.warn("[BiliLoader] 保存 CDN 节点缓存失败", error);
  }
  return (memo = nodes);
}

// 点播节点为 upos- 前缀的云镜像，其余为直播边缘节点
export function filterNodesByType(nodes, type) {
  const result = {};
  for (const [region, hosts] of Object.entries(nodes)) {
    const filtered = hosts.filter(h => type === "video" ? h.startsWith("upos-") : !h.startsWith("upos-"));
    if (filtered.length > 0) result[region] = filtered;
  }
  return result;
}

export function findRegionOf(nodes, host) {
  for (const [region, hosts] of Object.entries(nodes)) {
    if (hosts.includes(host)) return region;
  }
  return null;
}
