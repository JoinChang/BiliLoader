const GITHUB_REPO = "JoinChang/BiliLoader";
const RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

function compareVersions(current, latest) {
  const normalize = (version) => {
    const cleaned = String(version || "0.0.0").trim().replace(/^v/i, "");
    const [corePart, prerelease = ""] = cleaned.split("-", 2);
    const core = corePart.split(".").map((seg) => {
      const num = parseInt(seg, 10);
      return Number.isNaN(num) ? 0 : num;
    });
    return { core, prerelease };
  };
  const left = normalize(current);
  const right = normalize(latest);
  for (let i = 0; i < Math.max(left.core.length, right.core.length); i++) {
    const diff = (right.core[i] || 0) - (left.core[i] || 0);
    if (diff !== 0) return diff;
  }
  if (left.prerelease && !right.prerelease) return 1;
  if (!left.prerelease && right.prerelease) return -1;
  if (left.prerelease !== right.prerelease) {
    return right.prerelease.localeCompare(left.prerelease);
  }
  return 0;
}

function pickReleaseZipUrl(release) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const zipAssets = assets.filter((asset) =>
    typeof asset?.name === "string"
    && asset.name.toLowerCase().endsWith(".zip")
    && typeof asset.browser_download_url === "string"
  );
  const releaseZip = zipAssets.find((asset) => /^BiliLoader-.*\.zip$/i.test(asset.name))
    || zipAssets.find((asset) => !/source/i.test(asset.name))
    || zipAssets[0];
  return releaseZip?.browser_download_url || release?.zipball_url || null;
}

export async function checkUpdate() {
  const res = await fetch(RELEASE_API);
  if (!res.ok) throw new Error(`GitHub API 请求失败: ${res.status} ${res.statusText}`);
  const data = await res.json();
  const latest = data.tag_name;
  const current = BiliLoader.versions.bili_loader;
  const zipUrl = pickReleaseZipUrl(data);
  return {
    hasUpdate: Boolean(zipUrl) && compareVersions(current, latest) > 0,
    current,
    latest,
    body: data.body || "",
    url: data.html_url,
    zipUrl,
  };
}
