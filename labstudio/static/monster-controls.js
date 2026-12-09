import {api, notice} from "./ui.js";
import {monsterStudies, studyColor} from "./monster-studies.js";

const settings = [
  ["Body", ["dumpling", "bean", "pear", "mallow"]],
  ["Ears", ["bear", "bunny", "leaf", "horns", "frills"]],
  ["Expression", ["bright", "wink", "sleepy", "surprised"]],
];

function titleCase(word) {
  return word[0].toUpperCase() + word.slice(1);
}

export function monsterControls(doc) {
  const selected = (doc.monster_shape || "dumpling-bear-bright").split("-");
  const fields = settings.map(([label, choices], i) => {
    const options = choices.map(value =>
      `<option value="${value}" ${value === selected[i] ? "selected" : ""}>${titleCase(value)}</option>`
    ).join("");
    return `<label>${label}<select data-monster-field="${i}">${options}</select></label>`;
  });
  const studies = monsterStudies.map(([name]) => `<option>${name}</option>`).join("");
  return `<details class="monster-sculpt"><summary>Character shape</summary>
    <label>Starting point<select id="monster-study"><option value="">Custom</option>${studies}</select></label>
    <div class="design-pair">${fields.join("")}</div>
    <small>Make a new figure with editable features. Undo returns to this design.</small>
    <button type="button" class="secondary" data-sculpt>Make variation</button></details>`;
}

function closestFilament(hex, spools) {
  const channel = (color, start) => parseInt(color.slice(start, start + 2), 16);
  let id = 0;
  let distance = Infinity;
  for (const spool of spools) {
    const score = [1, 3, 5].reduce((sum, k) =>
      sum + (channel(spool.color, k) - channel(hex, k)) ** 2, 0);
    if (score < distance) {
      distance = score;
      id = spool.id;
    }
  }
  return id;
}

export function bindMonsterControls(pane, doc, filaments, apply) {
  const button = pane.querySelector("[data-sculpt]");
  const picker = pane.querySelector("#monster-study");
  const fields = [...pane.querySelectorAll("[data-monster-field]")];
  const selection = () => monsterStudies.find(row => row[0] === picker.value);
  picker.onchange = () => {
    const study = selection();
    if (study) study[1].split("-").forEach((value, i) => { fields[i].value = value; });
  };
  for (const field of fields) field.onchange = () => { picker.value = ""; };
  button.onclick = async () => {
    const shape = fields.map(field => field.value).join("-");
    const study = selection();
    button.disabled = true;
    try {
      const data = await (await api("design/monster-shape", "POST", {shape, study: study?.[0]})).json();
      if (!button.isConnected) return;
      const pla = filaments.filter(f => f.material?.toUpperCase().startsWith("PLA"));
      const compatible = pla.length ? pla : filaments.filter(f => f.material === filaments[0]?.material);
      const regions = data.regions.map(({id, name, ranges, color, accent}) => ({
        id, name, ranges, surface: "", pattern: "",
        filament: closestFilament(study ? studyColor(study, name, accent) : color, compatible),
      }));
      const base = regions.find(region => region.name === "Body")?.filament || 0;
      apply({
        name: study?.[0] || shape.split("-").map(titleCase).join(" "),
        form: "fused-monster", monster_shape: shape, width: data.dimensions[0], height: data.dimensions[1],
        layer: doc.layer, waist: 100, sectors: 1, rotation: 0, cuts: [], pattern_specs: {},
        regions: [{filament: base, surface: "", pattern: ""}],
        surface_masks: {version: data.version, detail: data.detail, topology: data.topology, regions},
      });
    } catch (error) {
      notice(error.message);
    } finally {
      button.disabled = false;
    }
  };
}
