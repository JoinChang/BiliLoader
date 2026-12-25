import { BaseComponent, Margin } from "./BaseComponent.js";

const ARROW_ICON = '<path fill="none" stroke-linejoin="round" stroke-linecap="round" stroke-width="145.067" stroke="currentColor" d="m341.333 170.667 341.334 341.332-341.334 341.335"></path>';

export function renderDropdown({ value, options, onChange, title, placement = "bottom-start", offset = 10, buttonClass = "mt_sm" }) {
  const { h } = Vue;
  const VDropdown = app.__vue_app__.component("VDropdown");
  const current = options.find(option => option.value === value);
  return h(VDropdown, {
    placement,
    trigger: "click",
    clickHide: true,
    offset,
  }, {
    default: () => h("button", {
      type: "button",
      title,
      class: ["vui_button dropdown_select--button p_relative fs_4 text_ellipsis text_left", buttonClass],
    }, [
      current?.label ?? String(value),
      h("svg", {
        xmlns: "http://www.w3.org/2000/svg",
        viewBox: "0 0 1024 1024",
        class: "dropdown_select--button--icon rotate_90 p_absolute",
        innerHTML: ARROW_ICON,
      }),
    ]),
    content: () => h("div", { class: "dropdown_select--content settings-dropdown" },
      options.map((option, index) => h("div", {
        key: option.value,
        class: [
          "dropdown_select--option",
          "cs_pointer",
          option.value === value && "is-active",
          index > 0 && "mt_xs",
        ],
        onClick: () => onChange(option.value),
      }, [
        h("div", { class: "dropdown_select--option-title" }, option.label),
      ]))
    ),
  });
}

export class Select extends BaseComponent {
  constructor({ label = "", defaultValue = "", options = [], onChange = () => {}, margin = { marginTop: Margin.MD } }) {
    super({ margin });
    this.value = Vue.ref(defaultValue);
    this._options = Vue.ref(options);
    this._component = {
      setup: () => () => Vue.h("div", null, [
        label && Vue.h("p", { class: "b_text text2" }, label),
        renderDropdown({
          value: this.value.value,
          options: this._options.value,
          onChange: value => this._changeValue(value, onChange),
        }),
      ]),
    };
  }

  setOptions(options, value) {
    this._options.value = options;
    if (value !== undefined) this.setValue(value);
  }
}
