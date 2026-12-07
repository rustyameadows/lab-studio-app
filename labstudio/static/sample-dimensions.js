// A blank dimension follows the selected form's original size.
export const sizeKeys = [
  "sample_width_mm", "sample_depth_mm", "sample_diameter_mm", "sample_height_mm", "sample_layers",
];
export const sizeOf = spec => Object.fromEntries(
  sizeKeys.filter(key => spec[key] != null).map(key => [key, spec[key]]),
);
export const formSizes = {
  tile: [42, 4, 16], cube: [28, 28, 28], cylinder: [20, 20, 52],
  sphere: [32, 32, 30], spindle: [32, 32, 36],
};
export const isRound = shape => shape !== "tile" && shape !== "cube";
export function extents(shape, spec, defaults = formSizes[shape]) {
  const height = spec.sample_layers == null
    ? spec.sample_height_mm ?? defaults[2]
    : Number((spec.sample_layers * spec.layer).toFixed(6));
  return [
    spec.sample_width_mm ?? spec.sample_diameter_mm ?? defaults[0],
    spec.sample_depth_mm ?? spec.sample_diameter_mm ?? defaults[1],
    height,
  ];
}

// Preserve a partially typed decimal while the live preview is redrawn.
function showValue(input, value) {
  if (value == null ? input.value === "" : input.valueAsNumber === value) return;
  input.value = value ?? "";
}

class SampleDimensions extends HTMLElement {
  connectedCallback() {
    const unitPicker = '<select aria-label="Sample height unit"><option value="mm">mm</option><option value="layers">layers</option></select>';
    this.innerHTML = ["Width", "Depth", "Diameter", "Height"].map(label => {
      const axis = label.toLowerCase();
      return `<label><span>${label}${axis === "height" ? "" : " (mm)"}</span>
        <span class="dimension-value"><input type="number" step="any" aria-label="Sample ${axis}" data-axis="${axis}">
        ${axis === "height" ? unitPicker : ""}</span></label>`;
    }).join("");
    this.unit = this.querySelector("select");
    this.fields = Object.fromEntries(
      [...this.querySelectorAll("input")].map(input => [input.dataset.axis, input]),
    );
    this.oninput = event => {
      event.stopPropagation();
      if (event.target.tagName !== "INPUT") return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.commit(event.target), 180);
    };
    this.onchange = event => {
      event.stopPropagation();
      clearTimeout(this.timer);
      if (event.target === this.unit) {
        const height = this.values.sample_layers != null
          ? this.values.sample_layers * this.layer
          : this.values.sample_height_mm ?? this.defaults[2];
        this.fields.height.value = this.unit.value === "layers"
          ? Math.max(1, Math.round(height / this.layer))
          : Number(height.toFixed(6));
        this.heightBounds();
        this.commit(this.fields.height);
      } else {
        this.commit(event.target);
      }
    };
  }

  disconnectedCallback() {
    clearTimeout(this.timer);
  }

  heightBounds() {
    const input = this.fields.height;
    const layers = this.unit.value === "layers";
    input.min = layers ? 1 : this.minimum;
    input.max = layers ? Math.floor(200 / this.layer + 1e-8) : 200;
    input.step = layers ? 1 : "any";
    input.placeholder = String(layers ? Math.round(this.defaults[2] / this.layer) : this.defaults[2]);
  }

  configure(shape, layer, values, defaults = formSizes[shape], minimum = layer) {
    this.values = sizeOf(values);
    this.layer = layer;
    this.defaults = defaults;
    this.minimum = minimum;
    for (const [axis, input] of Object.entries(this.fields)) {
      if (axis === "height") continue;
      const hidden = isRound(shape) !== (axis === "diameter");
      input.closest("label").hidden = input.disabled = hidden;
      input.min = 3;
      input.max = 200;
      input.placeholder = String(defaults[axis === "depth" ? 1 : 0]);
      showValue(input, values["sample_" + axis + "_mm"]);
    }
    this.unit.value = values.sample_layers != null ? "layers" : "mm";
    this.heightBounds();
    showValue(this.fields.height, values.sample_layers ?? values.sample_height_mm);
  }

  commit(input) {
    if (!this.isConnected || input.disabled || !input.validity.valid) return;
    const next = {...this.values};
    const axis = input.dataset.axis;
    let key = "sample_" + axis + "_mm";
    if (axis === "height") {
      delete next.sample_layers;
      delete next.sample_height_mm;
      if (this.unit.value === "layers") key = "sample_layers";
    }
    if (input.value === "") delete next[key];
    else next[key] = input.valueAsNumber;
    if (sizeKeys.every(field => next[field] === this.values[field])) return;
    this.values = next;
    this.dispatchEvent(new CustomEvent("sizechange", {detail: next}));
  }

  valid() {
    return Object.values(this.fields).every(input => input.reportValidity());
  }
}
customElements.define("sample-dimensions", SampleDimensions);
