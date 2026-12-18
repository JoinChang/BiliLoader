let closeActiveMenu;

// 复用客户端更多菜单的配色、悬停和禁用样式，改为按鼠标位置浮动。
const style = document.createElement("style");
style.textContent = `
  .more_dropdown--dropdown.bl-context-menu {
    position: fixed;
    inset: auto;
    transform: none;
    z-index: 10000;
    width: max-content;
    min-width: min(172px, 100vw - 16px);
    max-width: calc(100vw - 16px);
    max-height: calc(100vh - 16px);
    box-sizing: border-box;
    overflow: auto;
    overflow-wrap: anywhere;
    -webkit-app-region: no-drag;
  }
  .bl-context-menu button {
    width: 100%;
    min-height: 40px;
    height: auto;
    padding: 0 20px;
    border: 0;
    background: transparent;
  }
  .bl-context-menu span { margin-left: auto; padding-left: 16px; color: var(--text3); font-size: 12px; }
  .bl-context-menu hr { margin: 4px 12px; border: 0; border-top: 1px solid var(--line_regular); }
`;

function createItem(item) {
  if (item.type === "divider") {
    return document.createElement("hr");
  }

  const button = document.createElement("button");
  button.type = "button";
  button.className = "more_dropdown--dropdown--item";
  button.textContent = item.label;
  button.disabled = !!item.disabled;
  button.classList.toggle("more_dropdown--disabled", button.disabled);
  if (item.hint) {
    const hint = document.createElement("span");
    hint.textContent = item.hint;
    button.appendChild(hint);
  }
  button.onclick = () => {
    ContextMenu.close();
    item.onClick();
  };
  return button;
}

export class ContextMenu {
  // 每个窗口只显示一个菜单。返回的关闭函数只作用于这次打开的菜单。
  static show(event, items) {
    event.preventDefault();
    event.stopPropagation();
    ContextMenu.close();
    if (!style.isConnected) document.head.appendChild(style);

    const menu = document.createElement("div");
    menu.className = "more_dropdown--dropdown bl-context-menu";
    menu.append(...items.map(createItem));
    document.body.appendChild(menu);
    menu.style.left = `${Math.max(8, Math.min(event.clientX, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(event.clientY, innerHeight - menu.offsetHeight - 8))}px`;

    const controller = new AbortController();
    const { signal } = controller;
    const close = () => {
      if (closeActiveMenu !== close) return;
      controller.abort();
      menu.remove();
      closeActiveMenu = null;
    };
    closeActiveMenu = close;
    window.addEventListener("pointerdown", e => {
      if (!menu.contains(e.target)) close();
    }, { capture: true, signal });
    window.addEventListener("keyup", e => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
    }, { capture: true, signal });
    window.addEventListener("blur", close, { signal });
    window.addEventListener("resize", close, { signal });
    return close;
  }

  static close() {
    closeActiveMenu?.();
  }
}
