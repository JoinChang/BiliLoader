const SCREEN = ".v_gallery--screen";
const PICTURE = ".v_gallery--screen--pic";
const MIN_SCALE = 0.25;
const MAX_SCALE = 8;
const STEP = 1.25;

function installStyles() {
  const style = document.createElement("style");
  style.textContent = `
    /* 保留原生 sticky 按钮的滚动容器。 */
    .v_gallery ${SCREEN} { overflow: hidden; }
    .v_gallery ${PICTURE} {
      top: 50% !important;
      transition: none;
      cursor: grab;
      touch-action: none;
      user-select: none;
    }
    .v_gallery ${PICTURE}:active { cursor: grabbing; }
    .v_gallery .v_gallery--actions, .v_gallery .v_gallery--nav { pointer-events: none; }
    .v_gallery .v_gallery--actions--btn, .v_gallery .v_gallery--nav--btn { pointer-events: auto; }
    .bl-image-tools { z-index: 974; }
    .v_gallery:has(.v_gallery--console) .bl-image-tools { bottom: 86px; }
    .bl-image-scale { width: 56px; font-variant-numeric: tabular-nums; }
  `;
  document.head.appendChild(style);
}

async function readPng(url) {
  const response = await fetch(url, { credentials: "omit" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob());
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    return canvas.convertToBlob({ type: "image/png" });
  } finally {
    bitmap.close();
  }
}

function originalUrl(picture) {
  // Gallery 在原图地址末尾追加 @.webp 用于预览。
  const background = getComputedStyle(picture).backgroundImage;
  const source = background.match(/^url\("(.+)"\)$/)?.[1];
  if (!source) throw new Error("未找到预览图片地址");
  const url = new URL(source.replace(/@\.webp$/, ""));
  if (url.protocol === "http:") url.protocol = "https:";
  if (url.protocol !== "https:") throw new Error("不支持的图片地址");
  return url.href;
}

async function savePicture(picture) {
  try {
    await window.biliBridgePc.callNative("download/downloadURL", originalUrl(picture));
  } catch (error) {
    console.error("[image-viewer-enhance] 保存失败", error);
    BiliComponents.Toast.show({ content: "保存图片失败" });
  }
}

async function copyPicture(picture, linkOnly) {
  const label = linkOnly ? "图片链接" : "图片";
  try {
    const url = originalUrl(picture);
    if (linkOnly) {
      await navigator.clipboard.writeText(url);
    } else {
      const item = new ClipboardItem({ "image/png": readPng(url) });
      await navigator.clipboard.write([item]);
    }
    BiliComponents.Toast.show({ content: `${label}已复制` });
  } catch (error) {
    console.error("[image-viewer-enhance] 复制失败", error);
    BiliComponents.Toast.show({ content: `复制${label}失败` });
  }
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(value, max));
}

function createViewer(picture) {
  const screen = picture.parentElement;
  const gallery = screen.parentElement;
  let scale = 1;
  let angle = 0;
  let x = 0;
  let y = 0;
  let lastPoint;
  let closeMenu;

  const toolbar = new BiliComponents.Toolbar({
    container: gallery,
    label: "图片工具栏",
    autoHideMs: 3000,
  });
  toolbar.element.classList.add("bl-image-tools");
  const minus = toolbar.addButton({
    label: "缩小",
    iconPath: "M5 12h14",
    onClick: () => zoom(scale / STEP),
  });
  const percent = toolbar.addButton({ label: "还原视图", text: "100%", onClick: reset });
  percent.className = "bl-image-scale";
  const plus = toolbar.addButton({
    label: "放大",
    iconPath: "M5 12h14M12 5v14",
    onClick: () => zoom(scale * STEP),
  });
  toolbar.addDivider();
  toolbar.addButton({
    label: "适应窗口",
    iconPath: "M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4M8 9h8v6H8z",
    onClick: fit,
  });
  toolbar.addButton({
    label: "顺时针旋转",
    iconPath: "M20 10a8 8 0 1 0-1 6M20 4v6h-6",
    onClick: () => {
      angle = (angle + 90) % 360;
      fit();
    },
  });
  toolbar.addButton({
    label: "复制图片",
    iconPath: "M9 8h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM16 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2",
    onClick: () => copyPicture(picture, false),
  });
  toolbar.addButton({
    label: "保存图片",
    iconPath: "M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
    onClick: () => savePicture(picture),
  });

  function updateToolbar() {
    percent.textContent = `${Math.round(scale * 100)}%`;
    minus.disabled = scale <= minScale();
    plus.disabled = scale >= MAX_SCALE;
  }

  function imageSize() {
    const sideways = angle % 180 !== 0;
    return {
      width: sideways ? picture.offsetHeight : picture.offsetWidth,
      height: sideways ? picture.offsetWidth : picture.offsetHeight,
    };
  }

  function fitScale() {
    const { width, height } = imageSize();
    return Math.min(screen.clientWidth / width, screen.clientHeight / height, MAX_SCALE);
  }

  function minScale() {
    return Math.min(MIN_SCALE, fitScale());
  }

  function render() {
    picture.style.transform = `translate3d(-50%, -50%, 0) translate(${x}px, ${y}px) rotate(${angle}deg) scale(${scale})`;
  }

  function reset() {
    lastPoint = null;
    scale = 1;
    angle = 0;
    x = 0;
    // 长图从顶部开始阅读。
    y = Math.max(0, (picture.offsetHeight - screen.clientHeight) / 2);
    render();
    updateToolbar();
  }

  function fit() {
    scale = fitScale();
    x = 0;
    y = 0;
    render();
    updateToolbar();
  }

  function move(left, top) {
    // 允许在画布内自由移动，边缘留出可拖回的区域。
    const { width, height } = imageSize();
    const limitX = screen.clientWidth / 2 + Math.max(0, width * scale / 2 - 64);
    const limitY = screen.clientHeight / 2 + Math.max(0, height * scale / 2 - 64);
    x = clamp(left, -limitX, limitX);
    y = clamp(top, -limitY, limitY);
    render();
  }

  function zoom(next, point) {
    next = clamp(next, minScale(), MAX_SCALE);
    if (next === scale) return;
    // 工具栏以视口中心缩放，滚轮以指针为锚点。跨过 100% 时也保持锚点。
    const bounds = screen.getBoundingClientRect();
    const px = point ? point.clientX - bounds.left - bounds.width / 2 : 0;
    const py = point ? point.clientY - bounds.top - bounds.height / 2 : 0;
    const ratio = next / scale;
    scale = next;
    move(px + (x - px) * ratio, py + (y - py) * ratio);
    updateToolbar();
  }

  function onWheel(event) {
    if (!event.deltaY || event.target.closest(".v_gallery--actions, .v_gallery--nav")) return;
    event.preventDefault();
    event.stopPropagation();
    closeMenu?.();
    // 触控板的连续小增量按距离缩放，鼠标滚轮每次最多一档。
    const delta = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL
      ? event.deltaY / 100 : Math.sign(event.deltaY);
    zoom(scale * STEP ** -clamp(delta, -1, 1), event);
  }

  function drag(event) {
    if (event.button !== 0 || !event.isPrimary) return;
    picture.setPointerCapture(event.pointerId);
    lastPoint = event;
  }

  function onMove(event) {
    if (event.pointerId !== lastPoint?.pointerId) return;
    move(x + event.clientX - lastPoint.clientX, y + event.clientY - lastPoint.clientY);
    lastPoint = event;
  }

  function toggleZoom(event) {
    event.preventDefault();
    event.stopPropagation();
    if (Math.round(scale * 100) === 100 && angle === 0) zoom(2, event);
    else reset();
  }

  const listeners = new AbortController();
  const { signal } = listeners;
  picture.addEventListener("pointerdown", drag, { signal });
  picture.addEventListener("pointermove", onMove, { signal });
  picture.addEventListener("lostpointercapture", () => { lastPoint = null; }, { signal });
  picture.addEventListener("dblclick", toggleZoom, { signal });
  picture.addEventListener("contextmenu", event => {
    closeMenu = BiliComponents.ContextMenu.show(event, [
      { label: "复制图片", onClick: () => copyPicture(picture, false) },
      { label: "复制图片链接", onClick: () => copyPicture(picture, true) },
      { label: "保存图片", onClick: () => savePicture(picture) },
      { type: "divider" },
      { label: "放大", hint: "＋", disabled: scale >= MAX_SCALE, onClick: () => zoom(scale * STEP, event) },
      { label: "缩小", hint: "－", disabled: scale <= minScale(), onClick: () => zoom(scale / STEP, event) },
      { label: "还原大小", hint: `${Math.round(scale * 100)}%`, onClick: reset },
    ]);
  }, { signal });
  screen.addEventListener("wheel", onWheel, { signal, passive: false });
  const observer = new ResizeObserver(reset);
  observer.observe(screen);
  observer.observe(picture);
  reset();

  function dispose() {
    closeMenu?.();
    listeners.abort();
    observer.disconnect();
    toolbar.dispose();
    picture.style.removeProperty("transform");
  }

  return { picture, dispose };
}

function bindGallery(screen, onDispose) {
  const gallery = screen.parentElement;
  let viewer;
  function sync() {
    const picture = gallery.style.display === "none" ? null : screen.querySelector(PICTURE);
    if (viewer?.picture === picture) return;
    viewer?.dispose();
    viewer = picture ? createViewer(picture) : null;
  }

  // 切图时替换图片节点，关闭时仅隐藏并复用 Gallery。
  const observer = new MutationObserver(sync);
  observer.observe(screen, { childList: true });
  observer.observe(gallery, { attributes: true, attributeFilter: ["style"] });
  sync();
  onDispose(() => {
    observer.disconnect();
    viewer?.dispose();
  });
}

export function onReady({ onDispose }) {
  installStyles();
  const screen = document.querySelector(SCREEN);
  if (screen) {
    bindGallery(screen, onDispose);
  } else {
    const observer = new MutationObserver(() => {
      const screen = document.querySelector(SCREEN);
      if (!screen) return;
      observer.disconnect();
      bindGallery(screen, onDispose);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    onDispose(() => observer.disconnect());
  }
}
