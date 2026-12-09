import { surfaceRenderer } from "./surface-renderer.js";

const axes = ["X", "Y", "Z"];
const svgNS = "http://www.w3.org/2000/svg";
const dot = (v, w) => v[0] * w[0] + v[1] * w[1] + v[2] * w[2];
const mm = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

function meshBounds(mesh) {
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  const p = mesh.vertices;
  for (let i = 0; i < p.length; i += 6) {
    for (let j = 0; j < 3; j++) {
      lo[j] = Math.min(lo[j], p[i + j]);
      hi[j] = Math.max(hi[j], p[i + j]);
    }
  }
  return { lo, hi };
}

// Choose an outside edge of the projected bounds for each visible model axis.
// Edge-on dimensions have no screen length; show them again as the view turns.
export function dimensionLines({ lo, hi }, view) {
  const project = (p) => [
    view.width / 2 + dot(p, view.right) * view.scale,
    view.height / 2 - dot(p, view.up) * view.scale,
  ];
  const corners = Array.from({ length: 8 }, (_, k) =>
    project(axes.map((_, a) => (k & (1 << a) ? hi[a] : lo[a]))),
  );
  const lines = [];
  for (let a = 0; a < 3; a++) {
    const mask = 1 << a,
      [px, py] = corners[0],
      [qx, qy] = corners[mask];
    const span = Math.hypot(qx - px, qy - py);
    if (span < 26 || !(hi[a] > lo[a])) continue;
    let nx = (py - qy) / span,
      ny = (qx - px) / span;
    // Prefer dimensions below the footprint and to the right of the upright.
    if ((a === 2 ? nx : ny) < 0 || (Math.abs(a === 2 ? nx : ny) < 0.00001 && (a === 2 ? ny : nx) < 0)) {
      nx = -nx;
      ny = -ny;
    }
    const start = corners.reduce(
      (best, c, i) => (!(i & mask) && dot2(c) > dot2(corners[best]) ? i : best),
      0,
    );
    function dot2(c) {
      return c[0] * nx + c[1] * ny;
    }
    const p = corners[start],
      q = corners[start | mask];
    const offset = 16;
    const shift = (v, n) => [v[0] + nx * n, v[1] + ny * n];
    const u = shift(p, offset),
      v = shift(q, offset);
    const mid = shift([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], offset + 9);
    // The projected bounding box may extend beyond a tapered object's silhouette.
    // Keep both ends of each ruler on screen when that dimension fits the viewport.
    const inset = [view.width, view.height].map((size, i) => {
      const low = Math.min(u[i], v[i]),
        high = Math.max(u[i], v[i]);
      return high - low > size - 18 ? 0 : Math.max(9 - low, Math.min(0, size - 9 - high));
    });
    const place = (point) => point.map((coord, i) => coord + inset[i]);
    lines.push({
      axis: axes[a],
      length: hi[a] - lo[a],
      mid: place(mid),
      ruler: [place(u), place(v)],
      ticks: [
        [place(shift(p, 2)), place(shift(p, offset + 4))],
        [place(shift(q, 2)), place(shift(q, offset + 4))],
      ],
    });
  }
  return lines;
}

function rotate(pose, i, j, radians) {
  const c = Math.cos(radians),
    s = Math.sin(radians),
    a = pose[i],
    b = pose[j];
  pose[i] = a.map((v, k) => c * v - s * b[k]);
  pose[j] = b.map((v, k) => s * a[k] + c * b[k]);
}
function svg(name) {
  return document.createElementNS(svgNS, name);
}

export function designViews(stage) {
  const workspace = stage.closest(".design-workspace");
  const rail = document.createElement("aside");
  rail.className = "design-pinned-views";
  rail.setAttribute("aria-label", "Pinned views");
  stage.after(rail);
  const measures = svg("svg");
  measures.classList.add("design-dimensions");
  measures.setAttribute("role", "img");
  measures.setAttribute("aria-label", "Object dimensions");
  stage.append(measures);
  const button = workspace.querySelector("#design-measure-toggle");
  let showMeasurements = button?.getAttribute("aria-pressed") === "true";
  let scene,
    bounds,
    measuredMesh,
    measureView,
    sliceMode = false,
    frame = 0,
    serial = 0;
  const pins = new Map();
  // A single renderer owns the geometry buffer for every thumbnail.
  const staging = document.createElement("div");
  let renderer,
    painting,
    software = false;
  function presented(source) {
    const pin = painting;
    painting = null;
    if (pin?.visible && pins.has(pin.viewport)) {
      const target = pin.image;
      if (target.width !== source.width) target.width = source.width;
      if (target.height !== source.height) target.height = source.height;
      const context = target.getContext("2d");
      context.clearRect(0, 0, target.width, target.height);
      context.drawImage(source, 0, 0);
    }
    queue();
  }
  function releaseRenderer() {
    renderer?.dispose();
    renderer = null;
    painting = null;
  }
  function contextLost(event) {
    event.preventDefault();
    releaseRenderer();
    software = true;
    for (const pin of pins.values()) pin.dirty = true;
    queue();
  }
  if (button)
    button.onclick = () => {
      showMeasurements = !showMeasurements;
      button.setAttribute("aria-pressed", String(showMeasurements));
      measureView = null;
      measure();
    };
  function measure() {
    const shown = scene && showMeasurements;
    measures.style.display = shown ? "" : "none";
    if (!shown || (measureView === scene.view && measuredMesh === scene.mesh)) return;
    if (measuredMesh !== scene.mesh) {
      bounds = meshBounds(scene.mesh);
      measuredMesh = scene.mesh;
    }
    measureView = scene.view;
    const fragment = document.createDocumentFragment();
    const labels = [];
    for (const { axis, length, mid, ruler, ticks } of dimensionLines(bounds, scene.view)) {
      const group = svg("g"),
        path = svg("path"),
        label = svg("text");
      group.dataset.axis = axis;
      path.setAttribute(
        "d",
        [ruler, ...ticks].map(([a, b]) => "M" + a.join(" ") + " L" + b.join(" ")).join(" "),
      );
      label.setAttribute("x", Math.max(38, Math.min(scene.view.width - 38, mid[0])));
      label.setAttribute("y", Math.max(12, Math.min(scene.view.height - 9, mid[1])));
      label.textContent = axis + " " + mm.format(length) + " mm";
      labels.push(label.textContent);
      group.append(path, label);
      fragment.append(group);
    }
    measures.replaceChildren(fragment);
    measures.setAttribute("aria-label", "Object dimensions, " + labels.join(", "));
  }
  const resize = new ResizeObserver((entries) => {
    for (const { target } of entries) if (pins.has(target)) pins.get(target).dirty = true;
    queue();
  });
  const visibility = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const pin = pins.get(entry.target);
        if (!pin) continue;
        pin.visible = entry.isIntersecting;
        pin.dirty = true;
      }
      queue();
    },
    { root: rail },
  );
  function queue() {
    if (!frame && !painting && [...pins.values()].some((p) => p.visible && p.dirty))
      frame = requestAnimationFrame(draw);
  }
  function draw() {
    frame = 0;
    if (!scene) return;
    for (const pin of pins.values()) {
      if (!pin.dirty || !pin.visible) continue;
      const width = pin.viewport.clientWidth,
        height = pin.viewport.clientHeight;
      if (!width || !height) continue;
      pin.dirty = false;
      renderer ??= surfaceRenderer(staging, contextLost, software, true, presented);
      painting = pin;
      renderer.draw(
        scene.mesh,
        1,
        {
          ...pin.pose,
          width,
          height,
          scale:
            pin.zoom *
            Math.min(
              (width * 0.68) / scene.doc.width,
              (height * 0.83) / Math.max(scene.doc.height, scene.doc.width * 0.85),
            ),
          showRegions: scene.view.showRegions,
          isolate: scene.view.isolate,
        },
        scene.colors,
        scene.cut,
      );
      break;
    }
  }
  function remove(pin) {
    resize.unobserve(pin.viewport);
    visibility.unobserve(pin.viewport);
    pins.delete(pin.viewport);
    if (!pins.size) releaseRenderer();
    pin.card.remove();
  }
  function pin() {
    if (!scene || sliceMode) return;
    const { right, up, eye, zoom } = scene.view;
    const pose = structuredClone({ right, up, eye }),
      num = ++serial;
    const card = document.createElement("section");
    card.className = "design-view-card";
    const viewport = document.createElement("div");
    viewport.className = "pinned-viewport";
    viewport.tabIndex = 0;
    viewport.setAttribute("role", "group");
    viewport.setAttribute("aria-label", "Pinned view " + num + ". Drag or use arrow keys to rotate.");
    const head = document.createElement("header"),
      label = document.createElement("span"),
      close = document.createElement("button");
    label.textContent = (scene.name || "View") + " · " + num;
    close.type = "button";
    close.textContent = "×";
    close.title = "Remove pinned view " + num;
    close.setAttribute("aria-label", close.title);
    head.append(label, close);
    card.append(head, viewport);
    rail.append(card);
    const image = document.createElement("canvas");
    image.setAttribute("aria-hidden", "true");
    viewport.append(image);
    const item = { pose, zoom, card, viewport, image, dirty: true, visible: false };
    pins.set(viewport, item);
    resize.observe(viewport);
    visibility.observe(viewport);
    close.onclick = () => {
      remove(item);
      stage.focus({ preventScroll: true });
    };
    const orbit = (dx, dy) => {
      if (!dx && !dy) return;
      rotate(pose, "right", "eye", -dx * 0.009);
      rotate(pose, "up", "eye", dy * 0.008);
      label.textContent = "View · " + num;
      item.dirty = true;
      queue();
    };
    let pointer;
    viewport.onpointerdown = (e) => {
      if (e.button !== 0 || pointer) return;
      pointer = { id: e.pointerId, x: e.clientX, y: e.clientY };
      viewport.setPointerCapture(e.pointerId);
      viewport.focus({ preventScroll: true });
    };
    viewport.onpointermove = (e) => {
      if (pointer?.id !== e.pointerId) return;
      orbit(e.clientX - pointer.x, e.clientY - pointer.y);
      pointer.x = e.clientX;
      pointer.y = e.clientY;
    };
    viewport.onlostpointercapture =
      viewport.onpointercancel =
      viewport.onpointerup =
        () => {
          pointer = null;
        };
    viewport.onwheel = (e) => {
      e.preventDefault();
      item.zoom = Math.max(0.55, Math.min(3, item.zoom * Math.exp(-e.deltaY * 0.0015)));
      item.dirty = true;
      queue();
    };
    viewport.onkeydown = (e) => {
      const dir = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, 16], ArrowDown: [0, -16] }[
        e.key
      ];
      if (dir) {
        e.preventDefault();
        orbit(...dir);
      }
    };
    card.scrollIntoView({ block: "nearest" });
    viewport.focus({ preventScroll: true });
  }
  return {
    pin,
    scene(mesh, doc, colors, view, name, cut, sliced) {
      const changed =
        scene?.mesh !== mesh ||
        scene.colors !== colors ||
        scene.view.showRegions !== view.showRegions ||
        scene.view.isolate !== view.isolate ||
        scene.cut?.from !== cut?.from ||
        scene.cut?.to !== cut?.to;
      const restored = sliceMode && !sliced;
      scene = { mesh, doc, colors, view, name, cut };
      sliceMode = sliced;

      if (changed || restored) {
        for (const item of pins.values()) item.dirty = true;
        queue();
      }
      measure();
    },
    dispose() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      visibility.disconnect();
      for (const item of pins.values()) remove(item);
      rail.remove();
      measures.remove();
      if (button) button.onclick = null;
    },
  };
}
