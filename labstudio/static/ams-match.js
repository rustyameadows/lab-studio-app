import { api, esc, q, notice, idLabel } from "./ui.js";

export function reviewAms(panel, printer, filaments, status, saved, back) {
  const matches = status.ams_matches || {}, byId = new Map(filaments.map(f => [f.id, f]));
  const label = f => [f.name, f.brand, f.material, idLabel(f.id)].filter(Boolean).join(" · ");
  const options = ids => ids.map(id => byId.has(id) ? `<option value="${id}">${esc(label(byId.get(id)))}</option>` : "").join("");
  function bay(slot, m) {
    const tray = status.report.ams_slots["0:" + (Number(slot.slice(3))-1)];
    const dot = /^#[0-9a-f]{6}$/i.test(tray?.color) ? `<i class="ams-color" aria-label="${esc(tray.color)}" title="${esc(tray.color)}" style="background:${esc(tray.color)}"></i>` : "";
    const observation = tray ? (tray.material || "Unidentified spool") : "Empty";
    const recorded = byId.get(m.recorded_id);
    let controls = "";
    if (m.state === "empty") {
      if (recorded) controls = '<button class="secondary" data-save>Clear assignment</button>';
    } else {
      const others = filaments.map(f=>f.id).filter(id=>!m.candidates.includes(id));
      controls = `<label><span class="sr-only">Filament for AMS ${slot.slice(3)}</span><color-select><select aria-label="Filament for AMS ${slot.slice(3)}" required name="spool">
        <option value="">Choose library filament</option>${m.candidates.length ? `<optgroup label="Closest matches">${options(m.candidates)}</optgroup>` : ""}
        ${others.length ? `<optgroup label="Other library filaments">${options(others)}</optgroup>` : ""}</select></color-select></label>
        <button class="secondary" data-save>Confirm match</button>`;
    }
    return `<form class="ams-review-row" data-slot="${slot}"><h4>AMS ${slot.slice(3)}</h4>
      <p>${dot}Printer reports ${esc(observation)}</p>${recorded ? `<p>${m.state === "confirmed" ? "Matched" : "Recorded"} · ${esc(recorded.name)}</p>` : ""}
      ${controls}<p class="error" role="alert"></p></form>`;
  }
  panel.innerHTML = '<section><h3>Match AMS slots</h3>' + Object.entries(matches).map(([s,m])=>bay(s,m)).join("")
    + '<button type="button" class="secondary" data-back>Back to overview</button></section>';
  for (const form of panel.querySelectorAll("form")) {
    const slot = form.dataset.slot, m = matches[slot], button = q("[data-save]", form);
    if (!button) continue;
    const select = form.elements.spool;
    if (select) {
      if (m.state === "consistent" || m.state === "confirmed") select.value = String(m.recorded_id);
      else if (m.candidates.length === 1) select.value = String(m.candidates[0]);
      const update = () => {button.disabled = !select.value || (m.state === "confirmed" && Number(select.value) === m.recorded_id);};
      select.onchange = update; update();
    }
    form.onsubmit = async e => {
      e.preventDefault(); if (button.disabled) return;
      button.disabled = true;
      try {
        const device = await (await api("devices/"+printer.id+"/ams-match","POST",{
          version:status.device_version, slot, observation:m.observation, filament_id:select ? Number(select.value) : null
        })).json();
        saved(device);
        notice("Updated AMS " + slot.slice(3) + ".");
        back();
      } catch(e) {q(".error",form).textContent=e.message;button.disabled=false;}
    };
  }
  q("[data-back]",panel).onclick = back;
}
