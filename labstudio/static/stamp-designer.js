import { api, modal } from "./ui.js";
import { gridContours, importStampSvg } from "./stamp-artwork.js";

export function artworkPath(contours, project) {
  return contours.map(ring => ring.map((point, i) =>
    (i ? "L" : "M") + project(point).map(v => v.toFixed(3)).join(" ")
  ).join("") + "Z").join("");
}

function drawGrid(canvas, changed) {
  const n = 16;
  const cells = Array.from({length:n}, () => Array(n).fill(false));
  const context = canvas.getContext("2d");
  const cell = canvas.width / n;
  let paint = true, pointer = null, last = null, cursor = null;
  function redraw() {
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    for (let y=0; y<n; y++) for (let x=0; x<n; x++) {
      context.fillStyle = cells[y][x] ? "#20201f" : "#fff";
      context.fillRect(x*cell, y*cell, cell, cell);
      context.strokeStyle = "#d9d9d5";
      context.lineWidth = 1;
      context.strokeRect(x*cell+.5, y*cell+.5, cell, cell);
    }
    if (cursor && canvas.matches(":focus-visible")) {
      context.strokeStyle = "#2476c3";
      context.lineWidth = 3;
      context.strokeRect(cursor[0]*cell+2, cursor[1]*cell+2, cell-4, cell-4);
    }
  }
  const limit = v => Math.min(n-1, Math.max(0,v));
  function mark(e) {
    const box = canvas.getBoundingClientRect();
    const x = limit(Math.floor(n*(e.clientX-box.left)/box.width));
    const y = limit(Math.floor(n*(e.clientY-box.top)/box.height));
    const [a,b] = last || [x,y], steps = Math.max(Math.abs(x-a),Math.abs(y-b),1);
    for (let i=0; i<=steps; i++)
      cells[Math.round(b+(y-b)*i/steps)][Math.round(a+(x-a)*i/steps)] = paint;
    last = cursor = [x,y];
    redraw();
    changed(cells.some(row => row.includes(true)));
  }
  canvas.onpointerdown = e => {
    if (e.button !== 0 || pointer !== null) return;
    pointer = e.pointerId;
    canvas.setPointerCapture(pointer);
    last = null;
    mark(e);
  };
  canvas.onpointermove = e => { if (e.pointerId === pointer) mark(e); };
  canvas.onlostpointercapture = () => { pointer = last = null; };
  canvas.onkeydown = e => {
    const step = {ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1]}[e.key];
    if (!step && e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    cursor ||= [0,0];
    if (step) cursor = cursor.map((v,i) => limit(v+step[i]));
    else {
      cells[cursor[1]][cursor[0]] = paint;
      changed(cells.some(row => row.includes(true)));
    }
    redraw();
  };
  canvas.onfocus = () => { cursor ||= [0,0]; redraw(); };
  canvas.onblur = redraw;
  redraw();
  return { cells, tool(value) { paint = value; } };
}

export function editStampArtwork(mode, onUse) {
  const drawing = mode === "draw";
  modal(drawing ? "Create stamp" : "Import SVG", `
    <form class="stamp-designer">
      <div class="dialog-body">
        ${drawing ? `<div class="stamp-grid-tools" role="group" aria-label="Drawing tool">
          <button type="button" aria-pressed="true" data-grid-tool="draw">Draw</button>
          <button type="button" aria-pressed="false" data-grid-tool="erase">Erase</button></div>
          <canvas width="384" height="384" tabindex="0" aria-label="16 by 16 stamp grid. Drag to draw, or use the arrow keys and Space."></canvas>`
          : `<label>SVG artwork<input type="file" accept=".svg,image/svg+xml" required></label>
          <div class="stamp-art-preview" hidden aria-label="Imported silhouette"></div>
          <p class="stamp-art-hint">For lettering, convert text to outlines to keep the original typeface.</p>`}
        <label>Stamp name<input type="text" name="name" maxlength="64" required></label>
        <p class="stamp-error" role="alert"></p>
      </div>
      <div class="dialog-foot"><button type="button" class="secondary" data-cancel>Cancel</button>
        <button type="submit" class="primary" disabled>Use stamp</button></div>
    </form>`);
  const dialog = document.querySelector("#dialog"), form = dialog.querySelector(".stamp-designer");
  const name = form.elements.namedItem("name"), submit = form.querySelector("[type=submit]");
  const alert = form.querySelector("[role=alert]");
  let ready = false, saving = false, contours = [], source = "grid", revision = 0;
  const update = () => { submit.disabled = saving || !ready || !name.value.trim(); };
  name.value = drawing ? "Grid stamp" : "";
  name.oninput = update;
  const grid = drawing && drawGrid(form.querySelector("canvas"), value => {
    ready = value; alert.textContent = ""; update();
  });
  form.querySelectorAll("[data-grid-tool]").forEach(button => {
    button.onclick = () => {
      grid.tool(button.dataset.gridTool === "draw");
      form.querySelectorAll("[data-grid-tool]").forEach(b => b.setAttribute("aria-pressed", String(b === button)));
    };
  });
  const fileInput = form.querySelector("[type=file]");
  if (fileInput) fileInput.onchange = async () => {
    const file = fileInput.files[0], seq = ++revision, preview = form.querySelector(".stamp-art-preview");
    ready = false; alert.textContent = ""; preview.hidden = true; update();
    if (!file) return;
    try {
      const next = await importStampSvg(file);
      if (seq !== revision || !form.isConnected || !dialog.open) return;
      contours = next;
      source = file.name;
      name.value = file.name.replace(/\.svg$/i, "").slice(0,64);
      preview.innerHTML = '<svg viewBox="-0.6 -0.6 1.2 1.2" aria-hidden="true"><path fill-rule="evenodd" d="' +
        artworkPath(contours, ([x,y]) => [x,-y]) + '"/></svg>';
      preview.hidden = false;
      ready = true;
    } catch (error) { if (seq === revision) alert.textContent = error.message; }
    update();
  };
  form.querySelector("[data-cancel]").onclick = () => dialog.close();
  form.onsubmit = async e => {
    e.preventDefault();
    if (!ready || saving || !name.value.trim()) return;
    saving = true; update();
    try {
      const response = await api("design/stamp-shapes", "POST", {
        name: name.value.trim(), source, contours: drawing ? gridContours(grid.cells) : contours,
      });
      const shape = await response.json();
      if (form.isConnected && dialog.open) {
        dialog.close();
        onUse(shape);
      }
    } catch (error) {
      alert.textContent = error.message;
    } finally { saving = false; update(); }
  };
}
