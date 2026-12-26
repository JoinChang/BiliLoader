import { BaseComponent, Margin } from "./BaseComponent.js";
import { Toast } from "./Toast.js";

export const TextInputSize = Object.freeze({
  SM: "small",
  MD: "middle",
  LG: "large",
});

export class TextInput extends BaseComponent {
  constructor({
    label = "",
    placeholder = "",
    defaultValue = "",
    width = 170,
    size = TextInputSize.MD,
    disabled = false,
    onSubmit = () => {},
    onChange = () => {},
    margin = {
      marginTop: Margin.NONE,
      marginRight: Margin.NONE,
      marginBottom: Margin.NONE,
      marginLeft: Margin.NONE,
    },
  }) {
    super({ margin });
    this._label = label;
    this.value = Vue.ref(defaultValue);

    this._component = {
      setup: () => {
        const val = this.value;
        return () => {
          const { h, createVNode, Fragment } = Vue;
          const input = h("div", { class: "bl-text-input", style: `width: ${width}px;` }, [
            h(app.__vue_app__.component("VInput"), {
              size,
              disabled,
              placeholder,
              modelValue: val.value,
              "onUpdate:modelValue": v => this._changeValue(v, onChange),
              onKeydown: async (e) => {
                const submitted = val.value;
                if (e.key !== "Enter" || !submitted.trim()) return;
                try {
                  await onSubmit(submitted.trim());
                  if (val.value === submitted) this.setValue("");
                } catch (error) {
                  Toast.show({ content: `提交失败：${error.message}` });
                }
              },
            }),
          ]);
          if (!this._label) return input;
          return createVNode(Fragment, null, [
            h("p", { class: "b_text text2" }, this._label),
            h("div", { class: "mt_sm" }, [input]),
          ]);
        };
      }
    };
  }
}
