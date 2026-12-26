import { getCdnNodes, filterNodesByType, findRegionOf } from "./nodes.js";

const REFRESH_ICON = '<title>刷新节点列表</title><path fill="currentColor" d="M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.75 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/>';

function createLine({ config, onDispose }, type, label, tooltip, RefreshIcon) {
  const { Select, FlexRow, Margin, Tooltip } = window.BiliComponents;
  const key = "custom-cdn-" + type;
  let nodes = {};

  const regionSelect = new Select({
    onChange: region => {
      if (region !== "__custom__") return config.set(key, region ? nodes[region][0] : "");
    },
    margin: { marginTop: Margin.NONE },
  });
  const nodeSelect = new Select({
    onChange: value => config.set(key, value),
    margin: { marginTop: Margin.NONE, marginLeft: Margin.SM },
  });

  function syncSelection() {
    const host = config.get(key);
    const region = findRegionOf(nodes, host);
    const regions = [
      { label: "默认（自动分配）", value: "" },
      ...Object.keys(nodes).map(value => ({ label: value, value })),
    ];
    let hosts = [{ label: "自动", value: "" }];
    if (region) {
      hosts = nodes[region].map(value => ({ label: value, value }));
    } else if (host) {
      regions.push({ label: "自定义", value: "__custom__" });
      hosts = [{ label: "自定义：" + host, value: host }];
    }
    regionSelect.setOptions(regions, region || (host ? "__custom__" : ""));
    nodeSelect.setOptions(hosts, host);
  }

  syncSelection();
  onDispose(config.onChange(changed => {
    if (changed === key) syncSelection();
  }));
  return {
    controls: [
      Vue.h("div", { class: "flex_start", style: "align-items: center; margin-top: 15px;" }, [
        Vue.h("p", { class: "b_text text2 fs_4", style: "margin: 0 6px 0 0;" }, label),
        new Tooltip({ text: tooltip, placement: "right" }).renderVNode(),
      ]),
      new FlexRow({
        children: [regionSelect, nodeSelect, Vue.h(RefreshIcon)],
        margin: { marginTop: Margin.NONE },
      }),
    ],
    setNodes(allNodes) {
      nodes = filterNodesByType(allNodes, type);
      syncSelection();
    },
  };
}

export function cdnSettings(view, ctx) {
  const { Checkbox, FlexRow, Tooltip, Toast } = window.BiliComponents;
  const loading = Vue.ref(false);

  function RefreshIcon() {
    return Vue.h("svg", {
      class: "bl-cdn-refresh text3 cs_pointer",
      xmlns: "http://www.w3.org/2000/svg",
      viewBox: "0 0 24 24",
      width: "16",
      height: "16",
      style: {
        marginLeft: "10px", alignSelf: "flex-end", marginBottom: "8px", transition: "opacity .2s",
        opacity: loading.value ? 0.4 : 1,
        pointerEvents: loading.value ? "none" : "auto",
      },
      innerHTML: REFRESH_ICON,
      onClick: () => loadNodes(true),
    });
  }

  const video = createLine(ctx, "video", "视频 CDN 线路", "视频加载缓慢时，可切换到其他线路，切换后即时生效。", RefreshIcon);
  const live = createLine(ctx, "live", "直播 CDN 线路", "直播卡顿或无法加载时，可切换到其他线路，切换后即时生效。", RefreshIcon);

  // 两组控件共用一次请求，页面切换后丢弃旧结果。
  async function loadNodes(force) {
    if (loading.value || ctx.signal.aborted) return;
    loading.value = true;
    try {
      const nodes = await getCdnNodes(ctx, force);
      if (ctx.signal.aborted) return;
      video.setNodes(nodes);
      live.setNodes(nodes);
      if (force) {
        const total = Object.values(nodes).reduce((sum, hosts) => sum + hosts.length, 0);
        Toast.show({ content: total ? `节点列表已刷新（${total} 个节点）` : "刷新失败，请稍后重试" });
      }
    } catch (error) {
      if (ctx.signal.aborted) return;
      console.warn("[BiliLoader] 加载 CDN 节点失败", error);
      if (force) Toast.show({ content: "刷新失败，请稍后重试" });
    } finally {
      loading.value = false;
    }
  }

  loadNodes(false);
  const forceVideo = new FlexRow({
    children: [
      view.bind(ctx.config, "custom-cdn-video-force", Checkbox, { label: "强制视频线路" }),
      new Tooltip({
        text: "默认在选中节点没有该视频时会自动回退到其它节点。开启后强制只用选中线路，若该节点没有此视频将无法播放。",
        placement: "right",
      }),
    ],
  });
  return { video: [...video.controls, forceVideo], live: live.controls };
}
