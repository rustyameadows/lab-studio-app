// The draft is read upwards, in the same order the printer lays down material.
export function mountDraft(canvas, readout, current, begin, change, finish) {
  let row = 0,
    col = 0,
    stroke = null,
    frame = 0,
    active = false;
  const root = canvas.parentElement,
    zoom = root.querySelector("[data-magnify]"),
    scroll = root.querySelector("[data-scroll]"),
    windowLabel = root.querySelector("[data-window]");
  let magnified = false,
    first = 0;
  function windowFor(n) {
    const visible = magnified ? Math.min(n, 12) : n;
    first = magnified ? Math.max(0, Math.min(first, n - visible)) : 0;
    return visible;
  }
  zoom.onclick = () => {
    magnified = !magnified;
    first = Math.max(0, row - 5);
    zoom.setAttribute("aria-pressed", String(magnified));
    schedule();
  };
  scroll.oninput = () => {
    first = Number(scroll.value) - 1;
    row = first;
    schedule();
  };
  function draw() {
    frame = 0;
    const { spec, colors, names } = current(),
      rows = spec.rows,
      n = rows.length,
      cols = rows[0].length;
    row = Math.min(row, n - 1);
    col = Math.min(col, cols - 1);
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    const ratio = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    const ctx = canvas.getContext("2d");
    ctx.scale(ratio, ratio);
    const visible = windowFor(n),
      last = first + visible - 1;
    zoom.textContent = magnified ? "Show whole repeat" : "Magnify courses";
    windowLabel.textContent = magnified
      ? "Courses " + (first + 1) + "–" + (last + 1)
      : "Drag to paint";
    scroll.parentElement.hidden = !magnified || n <= visible;
    scroll.max = n - visible + 1;
    scroll.value = first + 1;
    scroll.nextElementSibling.textContent = first + 1;
    const left = 33,
      bottom = 18,
      dx = (w - left) / cols,
      dy = (h - bottom) / visible;
    ctx.font = "10px monospace";
    ctx.textBaseline = "middle";
    for (let j = first; j <= last; j++) {
      const y = (last - j) * dy;
      for (let i = 0; i < cols; i++) {
        ctx.fillStyle = colors[rows[j][i]];
        ctx.fillRect(left + i * dx, y, dx + 0.5, dy + 0.5);
      }
      if (dy >= 8) {
        ctx.fillStyle = "rgba(40,40,40,.1)";
        ctx.fillRect(left, y, w - left, 1);
      }
      if (
        j === first ||
        j === last ||
        dy > 16 ||
        ((j + 1) % Math.max(4, Math.ceil(visible / 5 / 4) * 4) === 0 &&
          (last - j) * dy > 13 &&
          (j - first) * dy > 13)
      ) {
        ctx.fillStyle = "#50504e";
        ctx.fillText(
          String(j + 1),
          2,
          Math.max(6, Math.min(h - bottom - 6, y + dy / 2)),
        );
      }
    }
    for (let i = 0; i < cols; i++) {
      ctx.fillStyle = "rgba(20,20,20,.22)";
      ctx.fillRect(left + i * dx, 0, 1, h - bottom);
      ctx.textAlign = "center";
      ctx.fillStyle = "#50504e";
      ctx.fillText(String.fromCharCode(65 + i), left + (i + 0.5) * dx, h - 5);
      ctx.textAlign = "left";
    }
    ctx.strokeStyle = "#aaa";
    ctx.lineWidth = 1;
    ctx.strokeRect(left + 0.5, 0.5, w - left - 1, h - bottom - 1);
    if (
      (active || document.activeElement === canvas) &&
      row >= first &&
      row <= last
    ) {
      const x = left + col * dx,
        y = (last - row) * dy;
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#fff";
      ctx.strokeRect(x + 1.5, y + 1, dx - 3, Math.max(2, dy - 2));
      ctx.lineWidth = 1;
      ctx.strokeStyle = "#111";
      ctx.strokeRect(x + 1.5, y + 1, dx - 3, Math.max(2, dy - 2));
    }
    readout.textContent =
      "Course " +
      (row + 1) +
      " · " +
      String.fromCharCode(65 + col) +
      " · " +
      names[rows[row][col]];
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function position(e) {
    const rows = current().spec.rows,
      rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left - 33) / (rect.width - 33),
      y = (e.clientY - rect.top) / (rect.height - 18);
    col = Math.max(
      0,
      Math.min(rows[0].length - 1, Math.floor(x * rows[0].length)),
    );
    const visible = windowFor(rows.length);
    row =
      first +
      visible -
      1 -
      Math.max(0, Math.min(visible - 1, Math.floor(y * visible)));
  }
  function paint(r, c) {
    const { spec, brush, tool } = current(),
      rows = spec.rows;
    if (tool === "alternate" && (r - stroke.first) % 2 !== 0) return;
    if (tool === "fill") {
      const old = rows[r][c];
      if (old === brush) return;
      const cells = [[r, c]];
      rows[r][c] = brush;
      while (cells.length) {
        const [y, x] = cells.pop();
        for (const [ny, nx] of [
          [y - 1, x],
          [y + 1, x],
          [y, x - 1],
          [y, x + 1],
        ]) {
          if (rows[ny]?.[nx] === old) {
            rows[ny][nx] = brush;
            cells.push([ny, nx]);
          }
        }
      }
    } else if (tool === "band") rows[r].fill(brush);
    else if (tool === "column") for (const line of rows) line[c] = brush;
    else rows[r][c] = brush;
  }
  canvas.onpointerdown = (e) => {
    if (e.button !== 0) return;
    position(e);
    active = true;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(e.pointerId);
    begin();
    stroke = { first: row, id: e.pointerId };
    paint(row, col);
    change();
    schedule();
  };
  canvas.onpointermove = (e) => {
    const lastRow = row,
      lastCol = col;
    position(e);
    active = true;
    if (stroke && stroke.id === e.pointerId) {
      const dr = row - lastRow,
        dc = col - lastCol,
        steps = Math.max(Math.abs(dr), Math.abs(dc));
      for (let i = 1; i <= steps; i++)
        paint(
          lastRow + Math.round((dr * i) / steps),
          lastCol + Math.round((dc * i) / steps),
        );
      if (steps) change();
    }
    schedule();
  };
  canvas.onpointerup = canvas.onlostpointercapture = () => {
    if (stroke) {
      stroke = null;
      finish();
    }
  };
  canvas.onpointerleave = () => {
    active = false;
    schedule();
  };
  canvas.onfocus = canvas.onblur = schedule;
  canvas.onkeydown = (e) => {
    const { spec } = current();
    if (e.key === "ArrowUp") row = Math.min(spec.rows.length - 1, row + 1);
    else if (e.key === "ArrowDown") row = Math.max(0, row - 1);
    else if (e.key === "ArrowLeft") col = Math.max(0, col - 1);
    else if (e.key === "ArrowRight")
      col = Math.min(spec.rows[0].length - 1, col + 1);
    else if (e.key === " " || e.key === "Enter") {
      begin();
      stroke = { first: row };
      paint(row, col);
      stroke = null;
      change();
      finish();
    } else return;
    const visible = windowFor(spec.rows.length);
    if (row < first) first = row;
    if (row >= first + visible) first = row - visible + 1;
    e.preventDefault();
    schedule();
  };
  const observer = new ResizeObserver(schedule);
  observer.observe(canvas);
  return {
    schedule,
    dispose() {
      observer.disconnect();
      cancelAnimationFrame(frame);
    },
  };
}
