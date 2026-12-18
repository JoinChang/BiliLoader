const style = document.createElement("style");
style.textContent = `
  .bl-toolbar {
    position: absolute;
    bottom: 20px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    background: rgba(24, 25, 28, .86);
    backdrop-filter: blur(16px);
    box-shadow: 0 2px 12px #0003;
    border: 1px solid #ffffff1f;
    border-radius: 24px;
    padding: 4px 8px;
    transition: opacity .18s;
    -webkit-app-region: no-drag;
  }
  .bl-toolbar.is-idle:not(:hover, :focus-within) { opacity: 0; pointer-events: none; }
  .bl-toolbar button {
    color: white;
    background: transparent;
    border: 0;
    display: grid;
    place-items: center;
    padding: 0 8px;
    height: 36px;
    min-width: 36px;
    border-radius: 18px;
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;
  }
  .bl-toolbar button:enabled:hover { background: #ffffff24; }
  .bl-toolbar button:disabled { opacity: .4; cursor: default; }
  .bl-toolbar-divider { height: 16px; width: 1px; background: #ffffff45; margin: 0 6px; }
`;

export class Toolbar {
  constructor({ container, label, autoHideMs = 0 }) {
    if (!style.isConnected) document.head.appendChild(style);
    this.element = document.createElement("div");
    this.element.className = "bl-toolbar";
    this.element.setAttribute("role", "toolbar");
    this.element.setAttribute("aria-label", label);
    container.appendChild(this.element);

    this.listeners = new AbortController();
    const { signal } = this.listeners;
    // 鼠标点击后保留原有焦点，键盘聚焦工具栏时保持可见。
    this.element.addEventListener("pointerdown", event => event.preventDefault(), { signal });
    if (autoHideMs > 0) {
      const show = () => {
        this.element.classList.remove("is-idle");
        clearTimeout(this.idleTimer);
        this.idleTimer = setTimeout(() => this.element.classList.add("is-idle"), autoHideMs);
      };
      container.addEventListener("pointermove", show, { signal });
      container.addEventListener("wheel", show, { capture: true, passive: true, signal });
      this.element.addEventListener("click", show, { signal });
      show();
    }
  }

  // 返回按钮节点，调用方可直接更新 textContent 和 disabled。
  addButton({ label, iconPath, text = label, onClick }) {
    const button = document.createElement("button");
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    if (iconPath) {
      button.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
        aria-hidden="true"><path/></svg>`;
      button.querySelector("path").setAttribute("d", iconPath);
    } else {
      button.textContent = text;
    }
    button.addEventListener("click", onClick, { signal: this.listeners.signal });
    this.element.appendChild(button);
    return button;
  }

  addDivider() {
    const divider = document.createElement("span");
    divider.className = "bl-toolbar-divider";
    divider.setAttribute("role", "separator");
    divider.setAttribute("aria-orientation", "vertical");
    this.element.appendChild(divider);
  }

  dispose() {
    this.listeners.abort();
    clearTimeout(this.idleTimer);
    this.element.remove();
  }
}
