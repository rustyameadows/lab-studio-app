import { partTypes } from "./parts.js";
import { profileFields, fillPresets, prepareModel } from "./print-profiles.js";
import { fileImage, photoCanvas } from "./photos.js";
import { api, esc, icon, idLabel, modal, notice, q } from "./ui.js";

import {
  catalog,
  materialFor,
  packageLabel,
  profileFor,
  variantsByCode,
} from "./catalog-data.js";
import {
  carrierArt,
  inventoryCarrierName,
  inventoryPackages,
  shadeTiles,
} from "./pickers.js";

const titles = {
  filaments: "filament",
  devices: "printer",
  parts: "part",
  preferences: "preference",
};
function field(key, title, value = "", options = {}) {
  const {
    type = "text",
    required = false,
    wide = false,
    list = "",
    hint = "",
    placeholder = "",
    limit = 120,
    max = 100000,
  } = options;
  const attrs =
    ' name="' +
    key +
    '" ' +
    (required ? "required " : "") +
    'maxlength="' +
    limit +
    '" ' +
    (placeholder ? 'placeholder="' + esc(placeholder) + '" ' : "") +
    (list ? 'list="' + list + '" ' : "");
  const input =
    type === "textarea"
      ? '<textarea rows="3"' + attrs + ">" + esc(value) + "</textarea>"
      : '<input type="' +
        type +
        '"' +
        attrs +
        'value="' +
        esc(value) +
        '" ' +
        (type === "number" ? `min="0" max="${max}" step="1"` : "") +
        ">";
  return (
    '<label class="field ' +
    (wide ? "wide" : "") +
    '"><span>' +
    title +
    "</span>" +
    input +
    (hint ? "<small>" + hint + "</small>" : "") +
    "</label>"
  );
}
function list(id, values) {
  return (
    '<datalist id="' +
    id +
    '">' +
    [...new Set(values.filter(Boolean))]
      .map((v) => '<option value="' + esc(v) + '"></option>')
      .join("") +
    "</datalist>"
  );
}
function filamentForm(row, state) {
  return (
    '<div class="form-grid">' +
    field("name", "Color / spool name", row.name, { required: true }) +
    field("material", "Material", row.material, {
      required: true,
      list: "materials",
    }) +
    field("brand", "Brand", row.brand, { list: "brands" }) +
    field("finish", "Finish", row.finish, { list: "finishes" }) +
    '<label class="field wide"><span>Catalog material</span><select name="material_id"><option value="">Unspecified</option>' +
    catalog.materials
      .filter((m) => m.maker !== "Other")
      .map(
        (m) =>
          '<option value="' +
          esc(m.id) +
          '"' +
          (row.material_id === m.id ? " selected" : "") +
          ">" +
          esc(m.maker + " · " + m.name) +
          "</option>",
      )
      .join("") +
    "</select></label>" +
    '<label class="field"><span>Strand diameter (mm)</span><input type="number" name="diameter_mm" step="any" min="0.5" max="5" list="strand-sizes" placeholder="Unknown" value="' +
    esc(row.diameter_mm) +
    '"></label>' +
    field("color", "Display color", row.color || "#888888", { type: "color" }) +
    '<fieldset id="editor-shades" class="wide visual-picker" hidden><legend>Filament color</legend><div class="shade-grid"></div></fieldset>' +
    inventoryPackages(row.profile_id ?? "generic-coil") +
    "</div>" +
    '<details class="intake"' +
    (row.grams != null || row.location ? " open" : "") +
    '><summary>Inventory details</summary><div class="form-grid">' +
    field("location", "Shelf or bin", row.location) +
    field("grams", "Remaining (g)", row.grams, { type: "number" }) +
    "</div></details>" +
    list("materials", [
      "PLA",
      "PETG",
      "ABS",
      "ASA",
      "TPU",
      "PA",
      ...state.filaments.map((r) => r.material),
    ]) +
    list(
      "strand-sizes",
      [
        ...new Set(
          catalog.materials.flatMap((m) => m.options.map((o) => o.diameter_mm)),
        ),
      ].sort((a, b) => a - b),
    ) +
    list("brands", [
      ...catalog.profiles.map((p) => p.maker).filter((m) => m !== "Other"),
      ...state.filaments.map((r) => r.brand),
    ]) +
    list("finishes", ["Matte", "Silk", "Gloss", "Translucent", "Metallic"]) +
    '<details class="intake" ' +
    (!row.id ? "open" : "") +
    '><summary>Label, product link or ID</summary><div class="form-grid">' +
    field("code", "Barcode / product ID", row.code) +
    field("url", "Product URL", row.url, { type: "url", limit: 2000 }) +
    '<div class="wide" id="match"></div></div><div class="photo-row"><button type="button" class="secondary" id="camera">' +
    icon("camera", 15) +
    'Use camera</button><label class="file-btn">Choose label photo<input id="upload" type="file" accept="image/*"></label><button type="button" class="plain" id="clear-photo" hidden>Remove photo</button></div>' +
    '<p class="hint" id="capture-hint">Check the label and confirm its details before saving.</p><video id="video" autoplay muted playsinline hidden></video><button type="button" id="snap" class="secondary" hidden>Capture label</button><img id="photo" alt="Spool label" hidden></details>' +
    field("notes", "Notes", row.notes, { type: "textarea", limit: 2000 }) +
    '<label class="toggle"><input type="checkbox" name="swatched" ' +
    (row.swatched ? "checked" : "") +
    "> Physical swatch printed</label>"
  );
}
export function editRecord(kind, row = {}, state, updated, dismiss) {
  const profile = kind === "preferences" && row.print_profile;
  const title = profile ? "print profile" : titles[kind];
  let content;
  if (kind === "filaments") content = filamentForm(row, state);
  else if (kind === "parts") {
    content = '<div class="form-grid">' +
      field("name", "Part name", row.name, {required:true, wide:true}) +
      field("category", "Part type", row.category, {list:"part-types", placeholder:"Other"}) +
      field("quantity", "Quantity on hand", row.quantity, {type:"number", max:Number.MAX_SAFE_INTEGER, placeholder:"Uncounted"}) +
      field("specification", "Size / specification", row.specification, {placeholder:"e.g. M3 × 8 mm"}) +
      field("material", "Material", row.material) +
      field("kit", "Kit", row.kit, {list:"part-kits"}) +
      field("location", "Location", row.location, {list:"part-locations"}) +
      field("notes", "Notes", row.notes, {type:"textarea", wide:true, limit:2000}) + "</div>" +
      list("part-types", [...partTypes, ...state.parts.map(p => p.category)]) +
      list("part-kits", state.parts.map(p => p.kit)) +
      list("part-locations", state.parts.map(p => p.location));
  } else if (kind === "devices")
    content =
      '<div class="form-grid">' +
      field("name", "Printer nickname", row.name, { required: true }) +
      field("model", "Bambu Lab model", row.model, {
        required: true,
        list: "models",
      }) +
      '<label class="field"><span>Feeder</span><select name="accessory"><option value="">Standalone</option>' +
      '<option value="ams-2-pro"' + (row.accessory === "ams-2-pro" ? " selected" : "") + '>AMS 2 Pro</option></select></label>' +
      field("location", "Location", row.location) +
      '<label class="field"><span>Recorded status</span><select name="status"><option value="">Not recorded</option>' +
      ["Ready", "Printing", "Paused", "Maintenance", "Offline"].map(s =>
        '<option' + (s === row.status ? ' selected' : '') + '>' + s + '</option>'
      ).join("") + '</select></label>' +
      field("last_used", "Last used", row.last_used, {type: "date"}) +
      field("notes", "Notes", row.notes, {
        type: "textarea",
        wide: true,
        limit: 2000,
      }) +
      "</div>" +
      list("models", [
        "A1",
        "A1 mini",
        "P1S",
        "P2S",
        "P1P",
        "X1 Carbon",
        "X1E",
        "H2D",
        ...state.devices.map((r) => r.model),
      ]);
  else if (profile) {
    content = '<div class="form-grid">' + field("name","Profile name",row.name,{required:true,wide:true})
      + profileFields(profile) + field("material","Material (optional)",row.material)
      + field("notes","Notes",row.notes,{type:"textarea",wide:true,limit:2000}) + "</div>";
  } else
    content =
      '<div class="form-grid">' +
      field("name", "Preference name", row.name, {
        required: true,
        wide: true,
      }) +
      '<label class="field"><span>Category</span><select name="category">' +
      ["Slicer", "Supports", "Material", "Other"]
        .map(
          (v) =>
            "<option " +
            (row.category === v ? "selected" : "") +
            ">" +
            v +
            "</option>",
        )
        .join("") +
      "</select></label>" +
      field("material", "Material (optional)", row.material, {
        list: "pref-materials",
      }) +
      field("printer", "Printer (optional)", row.printer, {
        list: "printers",
        wide: true,
      }) +
      field("notes", "What do you prefer?", row.notes, {
        required: true,
        type: "textarea",
        wide: true,
        limit: 2000,
      }) +
      "</div>" +
      list(
        "printers",
        state.devices.map((r) => r.name),
      ) +
      list(
        "pref-materials",
        state.filaments.map((r) => r.material),
      );
  modal(
    (row.id ? "Edit " : "Add ") + title,
    '<form id="record-form"><div class="dialog-body">' +
      content +
      '<p class="error" id="form-error" role="alert"></p></div><div class="dialog-foot">' +
      (row.id
        ? '<button class="danger" type="button" id="remove">Delete</button>'
        : "") +
      (kind === "preferences" && row.id && !profile ? '<button type="button" class="secondary" id="add-slicer-settings">Add slicer settings</button>' : "") +
      (profile && row.id ? '<button type="button" class="secondary" id="prepare-model">Prepare model…</button>' : "") +
      (kind === "filaments" && row.id
        ? '<button class="plain" type="button" id="to-bench">Design swatch</button>'
        : "") +
      '<button class="primary save" type="submit">Save ' +
      title +
      "</button></div></form>",
  );
  const form = q("#record-form"),
    dialog = q("#dialog");
  if (profile) fillPresets(form, profile).catch(e => {q("#form-error",form).textContent=e.message;});
  const addSettings = q("#add-slicer-settings",form);
  if (addSettings) addSettings.onclick = () => {
    const draft = {...row,...Object.fromEntries(new FormData(form)),print_profile:{}};
    const device = state.devices.find(d => d.name === draft.printer || d.model === draft.printer);
    if (device && ["P1S","P2S"].includes(device.model)) draft.print_profile.machine=device.model;
    editRecord(kind,draft,state,updated,dismiss);
  };
  const prepare = q("#prepare-model", form);
  if (prepare) {
    prepare.disabled = !profile.preset;
    prepare.onclick = () => prepareModel(row, state.filaments, () => editRecord(kind,row,state,updated,dismiss));
    form.addEventListener("input", () => {prepare.disabled=true; prepare.title="Save profile changes to prepare a model.";});
  }
  const photo =
    kind === "filaments" ? setupPhoto(form, row, state) : () => undefined;
  if (kind === "filaments") {
    const fields = form.elements;
    const disclosure = q(".package-disclosure", form);
    const shadePicker = q("#editor-shades", form);
    function updatePickers() {
      const id = fields.profile_id.value,
        profile = id && profileFor(id);
      q(".package-current", disclosure).innerHTML =
        carrierArt(id) +
        "<span>" +
        esc(
          profile && profile.maker !== "Other"
            ? profile.maker + " · " + profile.name
            : inventoryCarrierName(profile),
        ) +
        "</span>";
      const line = materialFor(fields.material_id.value);
      const options =
        line?.options.filter(
          (o) =>
            !fields.diameter_mm.value ||
            o.diameter_mm === Number(fields.diameter_mm.value),
        ) || [];
      const exact = options.filter((o) => o.profile_id === id);
      const names = [
        ...new Set((exact.length ? exact : options).flatMap((o) => o.colors)),
      ];
      shadePicker.hidden = !names.length;
      if (!names.length) return;
      const selected =
        names.includes(fields.name.value) &&
        line.colors[fields.name.value]?.toLowerCase() === fields.color.value
          ? fields.name.value
          : "";
      q(".shade-grid", shadePicker).innerHTML = shadeTiles(
        line,
        names,
        selected,
        "editor-shade",
      );
    }
    form.addEventListener("catalogmatch", updatePickers);
    disclosure.onchange = () => {
      updatePickers();
      disclosure.open = false;
      q("summary", disclosure).focus();
    };
    fields.diameter_mm.oninput = updatePickers;
    fields.name.onchange = fields.color.onchange = updatePickers;
    shadePicker.onchange = (e) => {
      const name = e.target.value;
      if (!name) {
        fields.color.focus();
        fields.color.click();
        return;
      }
      fields.name.value = name;
      fields.color.value = materialFor(fields.material_id.value).colors[name];
    };
    updatePickers();
    fields.material_id.onchange = () => {
      const line = materialFor(fields.material_id.value);
      if (!line) {
        updatePickers();
        return;
      }
      fields.brand.value = line.maker;
      fields.material.value = line.material;
      fields.finish.value = line.finish;
      const diameters = new Set(line.options.map((o) => o.diameter_mm));
      if (!fields.diameter_mm.value && diameters.size === 1)
        fields.diameter_mm.value = line.options[0].diameter_mm;
      updatePickers();
    };
  }
  if (row.id && kind === "filaments")
    q("#to-bench").onclick = () => {
      state.selected = row.id;
      dialog.close();
      location.hash = "bench";
    };
  if (row.id)
    q("#remove").onclick = async (event) => {
      if (event.target.dataset.confirm !== "yes") {
        event.target.dataset.confirm = "yes";
        event.target.textContent = "Confirm delete";
        return;
      }
      event.target.disabled = true;
      try {
        await api(kind + "/" + row.id + "?version=" + row.version, "DELETE");
        dialog.close();
        await updated();
        notice("Deleted " + title + ".");
      } catch (e) {
        q("#form-error").textContent = e.message;
        event.target.disabled = false;
      }
    };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    if (kind === "parts") data.quantity = data.quantity === "" ? null : Number(data.quantity);
    if (kind === "filaments") {
      delete data["editor-shade"];
      data.diameter_mm =
        data.diameter_mm === "" ? null : Number(data.diameter_mm);
      data.grams = data.grams === "" ? null : Number(data.grams);
      data.swatched = form.elements.swatched.checked;
      const image = photo();
      if (image !== undefined) data.photo = image;
    }
    if (kind === "devices" && row.loads) {
      data.loads = Object.fromEntries(Object.entries(row.loads).filter(([slot]) => slot === "rear" || data.accessory));
    }
    if (profile) {
      const {machine, preset, plate, layer_height, supports} = data;
      data.print_profile = {machine, preset, plate, layer_height:layer_height ? Number(layer_height) : null, supports};
      data.category = "Slicer";
      data.printer = machine;
    }
    if (row.id) data.version = row.version;
    const save = q(".save", form);
    save.disabled = true;
    try {
      await api(
        kind + (row.id ? "/" + row.id : ""),
        row.id ? "PUT" : "POST",
        data,
      );
      if (dismiss) await dismiss();
      else dialog.close();
      await updated();
      notice("Saved " + title + ".");
    } catch (err) {
      q("#form-error").textContent = err.message;
    } finally {
      save.disabled = false;
    }
  };
}
function setupPhoto(form, row, state) {
  const preview = q("#photo"),
    video = q("#video"),
    hint = q("#capture-hint"),
    match = q("#match");
  let photo,
    stream,
    cancelled = false,
    generation = 0;
  const stop = () => {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    video.hidden = true;
    q("#snap", form).hidden = true;
  };
  q("#dialog").addEventListener(
    "close",
    () => {
      cancelled = true;
      stop();
    },
    { once: true },
  );
  function showPhoto(src) {
    preview.hidden = !src;
    q("#clear-photo").hidden = !src;
    if (src) preview.src = src;
    else preview.removeAttribute("src");
  }
  if (row.has_photo)
    showPhoto("/api/v1/filaments/" + row.id + "/photo?v=" + row.version);
  function lookup() {
    const code = form.elements.code.value.trim(),
      url = form.elements.url.value.trim();
    const found = state.filaments.find(
      (r) =>
        r.id !== row.id &&
        ((code && code === r.code) || (url && url === r.url)),
    );
    match.replaceChildren();
    for (const draft of variantsByCode(code)) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "text-action";
      button.textContent = [
        draft.brand,
        materialFor(draft.material_id).name,
        draft.name,
        draft.diameter_mm + " mm",
        draft.profile_id ? packageLabel(profileFor(draft.profile_id)) : "",
      ]
        .filter(Boolean)
        .join(" · ");
      button.onclick = () => {
        for (const [key, value] of Object.entries(draft))
          form.elements[key].value = value;
        hint.textContent =
          "Catalog details copied. Review the label before saving.";
        form.dispatchEvent(new Event("catalogmatch"));
        match.replaceChildren();
      };
      match.append(button);
    }
    if (!found) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "text-action";
    button.textContent =
      "Use saved product details from " +
      idLabel(found.id) +
      " · " +
      found.name;
    button.onclick = () => {
      for (const key of [
        "name",
        "material",
        "color",
        "brand",
        "finish",
        "code",
        "url",
      ])
        form.elements[key].value = found[key];
      form.elements.diameter_mm.value = found.diameter_mm ?? "";
      form.elements.material_id.value = found.material_id || "";
      form.dispatchEvent(new Event("catalogmatch"));
      hint.textContent =
        "Product details copied. Review the label before saving.";
    };
    match.append(button);
  }
  form.elements.code.oninput = form.elements.url.oninput = lookup;
  async function capture(source) {
    const canvas = photoCanvas(source);
    photo = canvas.toDataURL("image/jpeg", 0.78);
    showPhoto(photo);
    stop();
    hint.textContent = "Label attached. Enter the details you can read on it.";
    const token = ++generation;
    let value;
    if ("BarcodeDetector" in window) {
      try {
        const results = await new window.BarcodeDetector().detect(canvas);
        value = results[0]?.rawValue;
      } catch {
        /* Try the host's optional offline reader. */
      }
    }
    if (!value && !cancelled && generation === token) {
      try {
        const response = await api("scan-label", "POST", { photo });
        value = (await response.json()).value;
      } catch {
        /* The photo remains available for transcription. */
      }
    }
    if (value && !cancelled && generation === token) {
      const key = /^https?:\/\//i.test(value) ? "url" : "code";
      if (value.length > form.elements[key].maxLength) {
        hint.textContent =
          "Label attached. The scanned code is too long for the product field.";
        return;
      }
      form.elements[key].value = value;
      hint.textContent =
        "Code captured. Review the product details before saving.";
      lookup();
    }
  }
  q("#camera").onclick = async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw new Error(
          "Camera unavailable here. Choose a label photo instead.",
        );
      stop();
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      if (cancelled) {
        stop();
        return;
      }
      video.srcObject = stream;
      video.hidden = false;
      q("#snap").hidden = false;
      await video.play();
      hint.textContent = "Frame the spool label, then capture it.";
    } catch (e) {
      stop();
      hint.textContent =
        "Camera unavailable. Choose a label photo or enter the details by hand.";
    }
  };
  q("#snap").onclick = () =>
    capture(video).catch((e) => (hint.textContent = e.message));
  q("#upload").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const img = await fileImage(file);
      if (!cancelled) await capture(img);
    } catch (err) {
      hint.textContent = err.message;
    }
  };
  q("#clear-photo").onclick = () => {
    generation++;
    photo = null;
    showPhoto(null);
    q("#upload").value = "";
    hint.textContent = "Label photo removed.";
  };
  return () => photo;
}
