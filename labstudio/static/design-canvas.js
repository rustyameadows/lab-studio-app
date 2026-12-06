import { surfaceRenderer } from "./surface-renderer.js";
import { pickRegion } from "./surface-pick.js";

export function designCanvas(stage, onPick, onCut) {
  let mesh,
    document,
    colors,
    view,
    frame = 0,
    pointer,
    moved = false;
  let az = -0.24,
    el = 0.19,
    zoom = 1;
  let engine = surfaceRenderer(stage, fallback);
  const guides = window.document.createElement("div");
  guides.className = "design-guides";
  stage.append(guides);
  let draggingCut = null,
    cuts = [];
  function guidePositions() {
    if (!view || !document) return;
    const dz = view.scale * view.up[2];
    for (const [i, button] of Array.from(guides.children).entries()) {
      const z = draggingCut?.index === i ? draggingCut.value : cuts[i];
      const y = view.height / 2 - (z - document.height / 2) * dz;
      button.style.top = y + "px";
      button.style.left =
        Math.min(
          view.width - 32,
          view.width / 2 + document.width * view.scale * 0.54 + 12,
        ) + "px";
      button.dataset.label = z + " mm";
    }
  }
  function setCuts(doc) {
    cuts = doc.cuts.slice();
    guides.replaceChildren();
    for (const [index, z] of cuts.entries()) {
      const button = window.document.createElement("button");
      button.className = "design-cut";
      button.type = "button";
      button.setAttribute(
        "aria-label",
        "Adjust boundary " + (index + 1) + ", " + z + " mm",
      );
      button.onpointerdown = (e) => {
        if (e.button !== 0 || !view) return;
        e.stopPropagation();
        e.preventDefault();
        button.setPointerCapture(e.pointerId);
        draggingCut = { index, origin: e.clientY, value: z };
        button.classList.add("moving");
      };
      function limit(value) {
        const min = (cuts[index - 1] || 0) + doc.layer,
          max = (cuts[index + 1] ?? doc.height) - doc.layer;
        return +(
          Math.max(
            Math.ceil((min - 0.00001) / doc.layer),
            Math.min(
              Math.floor((max + 0.00001) / doc.layer),
              Math.round(value / doc.layer),
            ),
          ) * doc.layer
        ).toFixed(4);
      }
      button.onpointermove = (e) => {
        if (draggingCut?.index !== index) return;
        draggingCut.value = limit(
          z + (draggingCut.origin - e.clientY) / (view.scale * view.up[2]),
        );
        guidePositions();
      };
      button.onpointerup = (e) => {
        if (draggingCut?.index !== index) return;
        e.stopPropagation();
        const value = draggingCut.value;
        draggingCut = null;
        button.classList.remove("moving");
        if (value !== z) onCut(index, value);
        guidePositions();
      };
      button.onpointercancel = () => {
        draggingCut = null;
        button.classList.remove("moving");
        guidePositions();
      };
      button.onkeydown = (e) => {
        if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        onCut(index, limit(z + (e.key === "ArrowUp" ? 1 : -1) * doc.layer));
      };
      guides.append(button);
    }
    guidePositions();
  }
  function fallback(event) {
    event.preventDefault();
    engine.dispose();
    engine = surfaceRenderer(stage, fallback, true);
    draw();
  }
  function paint() {
    frame = 0;
    if (!mesh) return;
    const width = stage.clientWidth,
      height = stage.clientHeight;
    if (!width || !height) return;
    const ca = Math.cos(az),
      sa = Math.sin(az),
      ce = Math.cos(el),
      se = Math.sin(el);
    view = {
      width,
      height,
      right: [ca, sa, 0],
      up: [-sa * se, ca * se, ce],
      eye: [sa * ce, -ca * ce, se],
      scale:
        zoom *
        Math.min(
          (width * 0.68) / document.width,
          (height * 0.83) / Math.max(document.height, document.width * 0.85),
        ),
    };
    engine.draw(mesh, 1, view, colors);
    guidePositions();
  }
  function draw() {
    if (!frame) frame = requestAnimationFrame(paint);
  }
  function reset() {
    az = -0.24;
    el = 0.19;
    zoom = 1;
    draw();
  }
  stage.onpointerdown = (e) => {
    if (!mesh || pointer || e.button !== 0) return;
    stage.setPointerCapture(e.pointerId);
    pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, az, el };
    moved = false;
  };
  stage.onpointermove = (e) => {
    if (e.pointerId !== pointer?.id) return;
    const dx = e.clientX - pointer.x,
      dy = e.clientY - pointer.y;
    if (Math.hypot(dx, dy) > 4) moved = true;
    if (moved) {
      az = pointer.az - dx * 0.009;
      el = Math.max(-1.35, Math.min(1.35, pointer.el + dy * 0.008));
      draw();
    }
  };
  stage.onpointerup = (e) => {
    if (pointer?.id !== e.pointerId) return;
    pointer = null;
    if (!moved && mesh && view) {
      const rect = stage.getBoundingClientRect();
      const role = pickRegion(
        mesh,
        view,
        1,
        e.clientX - rect.left,
        e.clientY - rect.top,
      );
      if (role != null) onPick(mesh.groups[role].region);
    }
  };
  stage.onlostpointercapture = stage.onpointercancel = () => {
    pointer = null;
  };
  stage.onwheel = (e) => {
    e.preventDefault();
    zoom = Math.min(3, Math.max(0.55, zoom * Math.exp(-e.deltaY * 0.0015)));
    draw();
  };
  stage.onkeydown = (e) => {
    if (e.key === "Home") reset();
    else if (e.key === "ArrowLeft") az -= 0.18;
    else if (e.key === "ArrowRight") az += 0.18;
    else if (e.key === "ArrowUp") el = Math.min(1.35, el + 0.12);
    else if (e.key === "ArrowDown") el = Math.max(-1.35, el - 0.12);
    else return;
    e.preventDefault();
    draw();
  };
  const observer = new ResizeObserver(draw);
  observer.observe(stage);
  function tint(doc, library) {
    if (!mesh) return;
    colors = mesh.groups.map((g) => {
      const r = doc.regions[g.region];
      const hex =
        library.get(
          r && !r.pattern && !r.surface_inks ? r.filament : g.filament,
        )?.color || "#C4C0B8";
      return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    });
    draw();
  }
  return {
    update(bytes, doc, library) {
      const n = new DataView(bytes).getUint32(0, true);
      const meta = JSON.parse(
        new TextDecoder().decode(new Uint8Array(bytes, 4, n)),
      );
      mesh = {
        solid: true,
        groups: meta.groups,
        vertices: new Float32Array(bytes, 4 + n, 6 * meta.vertices),
        indices: new Uint32Array(bytes, 4 + n + 24 * meta.vertices),
      };
      document = doc;
      setCuts(doc);
      tint(doc, library);
    },
    tint,
    reset,
    dispose() {
      observer.disconnect();
      cancelAnimationFrame(frame);
      engine.dispose();
    },
  };
}
