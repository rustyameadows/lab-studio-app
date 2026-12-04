import { api, esc, header, icon, idLabel, notice, q } from "./ui.js";

let benchGeneration = 0;
export function showBench(state, openEditor) {
  const run = ++benchGeneration,
    spools = state.filaments;
  if (!spools.some((s) => s.id === state.selected))
    state.selected = spools[0]?.id ?? null;
  const items = spools.map(
    (s) =>
      '<option value="' +
      s.id +
      '" ' +
      (s.id === state.selected ? "selected" : "") +
      ">" +
      esc(s.name) +
      " · " +
      esc(s.material) +
      " · " +
      idLabel(s.id) +
      "</option>",
  );
  q("#main").innerHTML =
    header("PRINTABLE SAMPLES", "Swatch bench") +
    '<div class="bench-layout"><section class="viewer"><div class="viewer-top"><span class="eyebrow">MODEL PREVIEW</span><button class="icon-btn" id="rotate" aria-label="Rotate preview">' +
    icon("rotate", 17) +
    '</button></div><canvas id="model" aria-label="Rotatable preview of the printable swatch"></canvas><div class="viewer-foot"><span id="dimensions"></span><span>Drag to rotate</span></div></section>' +
    '<section class="controls"><h2>Swatch design</h2><label class="field"><span>Filament</span><select id="spool-choice">' +
    (items.join("") || '<option value="">Design sample</option>') +
    "</select></label>" +
    '<fieldset><legend>Style</legend><div class="style-options"><label><input name="style" type="radio" value="index" checked><span><b class="shape index"></b>Index card</span></label><label><input name="style" type="radio" value="tag"><span><b class="shape tag"></b>Key tag</span></label></div></fieldset>' +
    '<label class="toggle"><input type="checkbox" id="with-label" checked>Raised label</label><label class="field"><span>Label text</span><input id="label-text" maxlength="10" pattern="[A-Z0-9 -]*" aria-describedby="label-help"></label><small class="hint" id="label-help">Up to 10 letters, digits, spaces or dashes.</small>' +
    '<label class="toggle"><input type="checkbox" id="sticker">Sticker recess <small>24 × 10 mm</small></label>' +
    '<button class="primary" id="one">' +
    icon("download", 16) +
    'Download swatch STL</button><p class="error" role="alert" id="bench-error"></p></section></div>' +
    '<section class="export-panel"><div><h2>Library set</h2><p>' +
    spools.filter((s) => s.swatched).length +
    " of " +
    spools.length +
    ' spools marked as swatched. The ZIP includes one STL per spool and a matching index. Raised labels use spool IDs.</p></div><button class="secondary" id="batch" ' +
    (!spools.length ? "disabled" : "") +
    ">" +
    icon("download", 16) +
    "Export library ZIP</button></section>" +
    '<section class="export-panel"><div><h2>Six-slot stand</h2><p>Keep six samples upright. Each slot is 3.8 mm wide. Print one sample and check the fit first.</p></div><button class="secondary" id="stand">' +
    icon("download", 16) +
    "Download stand STL</button></section>" +
    (spools.length
      ? '<button id="update-spool" class="text-action">Update the selected spool’s print status ' +
        icon("arrow", 15) +
        "</button>"
      : "");
  const canvas = q("#model"),
    err = q("#bench-error");
  let mesh = [],
    angle = -0.43,
    tilt = 0.78,
    version = 0,
    lastBlob = null,
    drag = null;
  const current = () => spools.find((s) => s.id === state.selected);
  const text = q("#label-text"),
    label = q("#with-label"),
    sticker = q("#sticker");
  const style = () => q('input[name="style"]:checked').value;
  const options = () => ({
    style: style(),
    label: label.checked,
    text: label.checked ? text.value : "",
    sticker: sticker.checked,
  });
  const color = () => current()?.color || "#da8456";
  function draw() {
    if (!canvas.isConnected) return;
    const rect = canvas.getBoundingClientRect(),
      dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);
    const width = style() === "tag" ? 56 : 64,
      depth = style() === "tag" ? 26 : 36;
    const a = Math.cos(angle),
      b = Math.sin(angle),
      ct = Math.cos(tilt),
      st = Math.sin(tilt);
    const scale = Math.min(rect.width / 85, rect.height / 65);
    function project(v) {
      const x = v[0] - width / 2,
        y = v[1] - depth / 2,
        u = x * a - y * b,
        t = x * b + y * a;
      return [
        rect.width / 2 + u * scale,
        rect.height / 2 - (t * st + v[2] * ct) * scale,
        -t * ct + v[2] * st,
      ];
    }
    const rgb = [1, 3, 5].map((i) => parseInt(color().slice(i, i + 2), 16));
    const faces = mesh
      .map(({ v, n }) => {
        const points = v.map(project);
        const shade =
          0.76 +
          0.19 * n[2] -
          0.15 * (n[0] * a - n[1] * b) -
          0.08 * (n[0] * b + n[1] * a) +
          (n[2] > 0.9 ? (v[0][2] - 2.4) * 0.15 : 0);
        return {
          points,
          z: points.reduce((s, p) => s + p[2], 0),
          fill:
            "rgb(" +
            rgb
              .map((c) =>
                Math.max(0, Math.min(255, Math.round(c * shade + 10))),
              )
              .join(",") +
            ")",
        };
      })
      .sort((a, b) => a.z - b.z);
    ctx.lineWidth = 0.65;
    ctx.lineJoin = "round";
    for (const { points, fill } of faces) {
      ctx.beginPath();
      ctx.moveTo(points[0][0], points[0][1]);
      ctx.lineTo(points[1][0], points[1][1]);
      ctx.lineTo(points[2][0], points[2][1]);
      ctx.closePath();
      ctx.fillStyle = ctx.strokeStyle = fill;
      ctx.fill();
      ctx.stroke();
    }
  }
  const resize = new ResizeObserver(() => {
    if (canvas.isConnected) draw();
    else resize.disconnect();
  });
  resize.observe(canvas);
  async function preview() {
    const seq = ++version;
    lastBlob = null;
    q("#one").disabled = true;
    err.textContent = "";
    text.disabled = !label.checked;
    q("#dimensions").textContent =
      (style() === "tag" ? "56 × 26" : "64 × 36") + " × 3 mm";
    try {
      const res = await api("exports/swatch", "POST", options()),
        blob = await res.blob(),
        dv = new DataView(await blob.arrayBuffer());
      if (seq !== version || run !== benchGeneration || !canvas.isConnected)
        return;
      const unpack = (i) => [0, 4, 8].map((k) => dv.getFloat32(i + k, true));
      mesh = Array.from({ length: dv.getUint32(80, true) }, (_, i) => {
        const j = 84 + i * 50;
        return {
          n: unpack(j),
          v: [unpack(j + 12), unpack(j + 24), unpack(j + 36)],
        };
      });
      lastBlob = blob;
      draw();
      q("#one").disabled = false;
    } catch (e) {
      if (seq === version && canvas.isConnected) {
        err.textContent = e.message;
        mesh = [];
        draw();
      }
    }
  }
  const choose = () => {
    const s = current();
    text.value = s ? idLabel(s.id) : "SAMPLE";
    preview();
  };
  q("#spool-choice").onchange = (e) => {
    state.selected = Number(e.target.value);
    choose();
  };
  text.oninput = () => {
    text.value = text.value.toUpperCase();
    preview();
  };
  document
    .querySelectorAll('input[name="style"],#with-label,#sticker')
    .forEach((el) => (el.onchange = preview));
  q("#rotate").onclick = () => {
    angle += Math.PI / 6;
    draw();
  };
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    drag = [e.clientX, e.clientY];
  };
  canvas.onpointermove = (e) => {
    if (drag) {
      angle += (e.clientX - drag[0]) * 0.012;
      tilt = Math.max(
        0.18,
        Math.min(1.48, tilt + (e.clientY - drag[1]) * 0.008),
      );
      drag = [e.clientX, e.clientY];
      draw();
    }
  };
  canvas.onpointerup = canvas.onpointercancel = () => (drag = null);
  function download(blob, name) {
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  q("#one").onclick = () => {
    if (lastBlob)
      download(
        lastBlob,
        (label.checked && text.value.trim() ? text.value.trim() : "blank") +
          "-" +
          style() +
          ".stl",
      );
  };
  async function extra(button, path, name) {
    button.disabled = true;
    try {
      const response = await api("exports/" + path, "POST", options());
      download(await response.blob(), name);
    } catch (e) {
      notice(e.message);
    } finally {
      button.disabled = false;
    }
  }
  q("#stand").onclick = (e) =>
    extra(e.currentTarget, "stand", "lab-studio-six-slot-stand.stl");
  q("#batch").onclick = (e) =>
    extra(e.currentTarget, "library", "lab-studio-" + style() + "-library.zip");
  if (q("#update-spool"))
    q("#update-spool").onclick = () => openEditor("filaments", current());
  choose();
}
