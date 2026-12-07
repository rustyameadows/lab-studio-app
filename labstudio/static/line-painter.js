import { defaultPair, lineRoles, paintedPair } from "./layered-check.js";
import { q } from "./ui.js";

const sections = {
  crossing: "Crossing",
  lower: "Lower edge",
  upper: "Upper edge",
  plain: "Plain row",
};
const roleLabels = ["Ground", "Column", "Band"];
export const painterPanel = `<section class="line-painter cad-inspector" aria-label="Line painter" hidden>
  <div class="paint-heading"><h3>Paint lines</h3><button type="button" data-done>Done</button></div>
  <fieldset class="paint-brushes"><legend>Filament brush</legend>${lineRoles
    .map(
      (r, i) =>
        `<button type="button" data-role="${r}" aria-pressed="false"><i></i><span>${roleLabels[i]}</span></button>`,
    )
    .join("")}</fieldset>
  <label class="paint-section">Section<select data-zone>${Object.entries(
    sections,
  )
    .map(([v, label]) => `<option value="${v}">${label}</option>`)
    .join("")}</select></label>
  <div class="paint-scale"><span>Line</span><span data-columns>Left / right</span></div>
  <div class="paint-board" tabindex="0" role="group" aria-label="Paint print lines" aria-describedby="line-keys"><canvas aria-hidden="true"></canvas></div>
  <output class="paint-readout" aria-live="polite"></output>
  <p id="line-keys">Drag to paint. Use arrow keys to select a line and Space to paint.</p>
  <div class="paint-history"><button type="button" data-undo>Undo</button><button type="button" data-redo>Redo</button><button type="button" data-reset>Reset section</button></div>
</section>`;

export function mountLinePainter(root, initial, onChange) {
  let paint = { ...initial },
    zone = "crossing",
    brush = "warp",
    line = 1,
    side = 1;
  let recipe,
    colors,
    names,
    last = null,
    pointer = null,
    stroke = null;
  const undo = [],
    redo = [];
  const board = q(".paint-board", root),
    canvas = q("canvas", board);
  const linked = () => zone === "lower" || zone === "upper";
  const count = () =>
    linked()
      ? recipe.edge_layers
      : zone === "plain"
        ? recipe.band_layers
        : recipe.band_layers - 2 * recipe.edge_layers;
  function render() {
    if (root.hidden || !recipe) return;
    const n = count();
    line = Math.min(line, n);
    const w = Math.max(120, board.clientWidth),
      h = Math.max(105, n * 9);
    const scale = window.devicePixelRatio || 1;
    canvas.style.height = h + "px";
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const g = canvas.getContext("2d");
    g.scale(canvas.width / w, canvas.height / h);
    const start = 30,
      half = (w - start) / 2;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, w, h);
    g.font = "10px monospace";
    g.textBaseline = "middle";
    g.textAlign = "right";
    for (let k = 1; k <= n; k++) {
      const y = Math.round(((n - k) * h) / n),
        end = Math.round(((n - k + 1) * h) / n);
      const pair = paintedPair({ ...recipe, line_paint: paint }, zone, k);
      for (let j = 0; j < 2; j++) {
        g.fillStyle = colors[lineRoles.indexOf(pair[j])];
        g.fillRect(start + j * half, y, half + 0.5, end - y);
      }
      if (k === 1 || k === n || (k % 5 === 0 && k < n - 1 && k > 2)) {
        g.fillStyle = "#444";
        g.fillText(k, start - 7, (y + end) / 2);
      }
    }
    const rowH = h / n,
      x = start + (linked() ? 0 : side * half);
    const y = (n - line) * rowH,
      width = linked() ? 2 * half : half;
    g.strokeStyle = "white";
    g.lineWidth = 3;
    g.strokeRect(x + 2, y + 2, width - 4, rowH - 4);
    g.strokeStyle = "#171717";
    g.lineWidth = 1;
    g.strokeRect(x + 2, y + 2, width - 4, rowH - 4);
    const role = paintedPair({ ...recipe, line_paint: paint }, zone, line)[
      linked() ? 0 : side
    ];
    q("output", root).textContent =
      `Line ${line} / ${n} · ${linked() ? "Both sides" : side ? "Right" : "Left"} · ${names[lineRoles.indexOf(role)]}`;
    q("[data-columns]", root).textContent = linked()
      ? "Continuous edge"
      : "Left / right";
    q("[data-undo]", root).disabled = !undo.length;
    q("[data-redo]", root).disabled = !redo.length;
    q("[data-reset]", root).disabled = !Object.keys(paint).some((key) =>
      key.startsWith(zone + ":"),
    );
    for (const [i, key] of lineRoles.entries()) {
      const b = q('[data-role="' + key + '"]', root);
      b.setAttribute("aria-pressed", String(key === brush));
      q("i", b).style.backgroundColor = colors[i];
      q("span", b).textContent = names[i];
      b.title = roleLabels[i] + " · " + names[i];
    }
  }
  function remember(before) {
    if (JSON.stringify(before) === JSON.stringify(paint)) return;
    undo.push(before);
    if (undo.length > 100) undo.shift();
    redo.length = 0;
  }
  function apply(k, col) {
    const key = zone + ":" + k,
      base = defaultPair(zone, k),
      pair = [...(paint[key] || base)];
    if (linked()) pair.fill(brush);
    else pair[col] = brush;
    if (pair.every((v, i) => v === base[i])) delete paint[key];
    else paint[key] = pair;
  }
  function point(e) {
    const rect = canvas.getBoundingClientRect(),
      n = count();
    return [
      Math.max(
        1,
        Math.min(n, n - Math.floor(((e.clientY - rect.top) / rect.height) * n)),
      ),
      Number(e.clientX - rect.left >= 30 + (rect.width - 30) / 2),
    ];
  }
  function drawTo(e) {
    const [k, col] = point(e);
    if (last && last[1] === col)
      for (let i = Math.min(k, last[0]); i <= Math.max(k, last[0]); i++)
        apply(i, col);
    else apply(k, col);
    line = k;
    side = col;
    last = [k, col];
    onChange();
  }
  board.onpointerdown = (e) => {
    if (e.button !== 0 || pointer !== null) return;
    board.focus({ preventScroll: true });
    pointer = e.pointerId;
    board.setPointerCapture(pointer);
    stroke = { ...paint };
    last = null;
    drawTo(e);
  };
  board.onpointermove = (e) => {
    if (e.pointerId === pointer) drawTo(e);
  };
  function finish() {
    if (pointer === null) return;
    remember(stroke);
    pointer = null;
    stroke = null;
    last = null;
    render();
  }
  board.onpointerup = finish;
  board.onpointercancel = finish;
  board.onlostpointercapture = finish;
  board.onkeydown = (e) => {
    if (e.key === "ArrowUp") line = Math.min(count(), line + 1);
    else if (e.key === "ArrowDown") line = Math.max(1, line - 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight")
      side = Number(e.key === "ArrowRight");
    else if (e.key === "Home") line = 1;
    else if (e.key === "End") line = count();
    else if (e.key === " " || e.key === "Enter") {
      const before = { ...paint };
      apply(line, side);
      remember(before);
      onChange();
    } else return;
    e.preventDefault();
    render();
  };
  q("[data-zone]", root).onchange = (e) => {
    zone = e.target.value;
    line = 1;
    render();
  };
  for (const b of root.querySelectorAll("[data-role]"))
    b.onclick = () => {
      brush = b.dataset.role;
      render();
    };
  function travel(from, to) {
    if (!from.length) return;
    to.push(paint);
    paint = { ...from.pop() };
    onChange();
  }
  q("[data-undo]", root).onclick = () => travel(undo, redo);
  q("[data-redo]", root).onclick = () => travel(redo, undo);
  q("[data-reset]", root).onclick = () => {
    const before = { ...paint };
    paint = Object.fromEntries(
      Object.entries(paint).filter(([k]) => !k.startsWith(zone + ":")),
    );
    remember(before);
    onChange();
  };
  const resize = new ResizeObserver(() => render());
  resize.observe(board);
  return {
    get paint() {
      return paint;
    },
    update(spec, hex, labels) {
      recipe = spec;
      colors = hex;
      names = labels;
      render();
    },
    dispose() {
      resize.disconnect();
    },
  };
}
