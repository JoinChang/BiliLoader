export const Margin = Object.freeze({
    NONE: "none",
    ZERO: "0",
    XS: "xs",
    SM: "sm",
    MD: "md",
    LG: "lg",
    XL: "xl",
    XXL: "xxl",
});

export class BaseComponent {
    constructor({
        margin = {
            marginTop: Margin.NONE,
            marginRight: Margin.NONE,
            marginBottom: Margin.NONE,
            marginLeft: Margin.NONE,
        },
    } = {}) {
        this._margin = margin;

        // 在 Component 外层是否包裹一层 Wrapper（样式会对其生效）
        this._wrapper_component = null;
        // Vue 组件的构造函数
        this._component = null;
        // Vue 组件的 props
        this._props = {};
        // Vue 组件的 slots
        this._slots = {};
    }

    async _changeValue(value, onChange) {
        const previous = this.value.value;
        this.setValue(value);
        const revision = this._revision;
        try {
            const saved = await onChange(value);
            if (saved === false && revision === this._revision) this.setValue(previous);
            return saved;
        } catch (error) {
            if (revision === this._revision) this.setValue(previous);
            throw error;
        }
    }

    setValue(value) {
        this._revision = (this._revision || 0) + 1;
        this.value.value = value;
    }

    // 初始化 Vue 组件
    _initVNode() {
        return Vue.createVNode(this._component, { ...this._props }, { ...this._slots });
    }

    // 渲染 Vue 组件为 VNode
    renderVNode() {
        const { mergeProps, createVNode } = Vue;

        let vnode = this._initVNode();

        if (this._wrapper_component) {
            vnode = createVNode(this._wrapper_component, {}, [vnode]);
        }

        const target = document.createElement("div");
        this._applyBaseStyles(target);
        const props = { class: target.className };
        if (target.style.length) props.style = target.style.cssText;
        vnode.props = mergeProps(vnode.props, props);

        return vnode;
    }

    _applyBaseStyles(target) {
        const classMap = {
            marginTop: "mt",
            marginRight: "mr",
            marginBottom: "mb",
            marginLeft: "ml",
        };

        for (const [key, prefix] of Object.entries(classMap)) {
            const value = this._margin[key];
            if (typeof value === "number") {
                target.style[key] = `${value}px`;
            } else if (value && value !== Margin.NONE) {
                target.classList.add(`${prefix}_${value}`);
            }
        }
    }
}
