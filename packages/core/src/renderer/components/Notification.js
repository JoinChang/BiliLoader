import { waitForVueAppContext } from "../utils/vueAppReady.js";

export const NotificationPosition = Object.freeze({
    TOP_LEFT: "top-left",
    TOP_RIGHT: "top-right",
    BOTTOM_LEFT: "bottom-left",
    BOTTOM_RIGHT: "bottom-right",
});

export class Notification {
    constructor({
        title,
        content,
        position = NotificationPosition.BOTTOM_RIGHT,
        offset = 16,
        duration = 5000,
        onClose = () => {},
    }) {
        this._wrapper = document.createElement("div");
        this._props = {
            position,
            duration,
            offset,
            titleText: title,
            onClose,
        };
        this._slots = {
            default: () => content,
        };
    }

    render() {
        const { h, render } = Vue;

        const vnode = h(app.__vue_app__.component("VNotification"), {
            ...this._props,
            "onDestroy": (value) => {
                this._props.visible = value;
                if (!value) this.hide();
            }
        }, {
            ...this._slots,
        });

        render(vnode, this._wrapper);
    }

    async show() {
        await waitForVueAppContext();
        document.body.appendChild(this._wrapper);
        this.render();
    }

    hide() {
        Vue.render(null, this._wrapper);
        this._wrapper.remove();
    }
}
