import { chipFaceAt } from "./design-face.js";
import { bandsOf } from "./design-bands.js";
import { surfaceRenderer } from "./surface-renderer.js";
import { pickSurface } from "./surface-pick.js";

// Show the face of the chip and the open mouths of the vessel starters.
const stockElevation = new Map([
  ["poker-chip", 0.56], ["vase", 0.32], ["espresso-cup", 0.42], ["pencil-cup", 0.42],
]);

export function designCanvas(stage, onPick, onCut, onTrack, readMesh) {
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
  let engine = surfaceRenderer(stage, fallback, false, true);
  const reference = window.document.createElement("div");
  reference.className = "design-cut-reference";
  reference.hidden = true;
  stage.prepend(reference);
  const guides = window.document.createElement("div");
  guides.className = "design-guides";
  stage.append(guides);
  let draggingCut,
    pendingCut,
    hovered,
    focused,
    library,
    committed,
    renderedCuts;
  let cuts = [],
    cameraKey;
  function activeCut() {
    const index = hovered ?? focused;
    return (
      draggingCut ||
      pendingCut ||
      (index != null && index < cuts.length
        ? { index, value: cuts[index] }
        : null)
    );
  }
  function guidePositions() {
    if (!view || !document) return;
    const active = activeCut();
    reference.hidden = !active;
    const yFor = (z) =>
      view.height / 2 - (z - document.height / 2) * view.scale * view.up[2];
    if (active) reference.style.top = yFor(active.value) + "px";
    const left = Math.min(
      view.width - 32,
      view.width / 2 + document.width * view.scale * 0.54 + 12,
    );
    for (const [i, button] of Array.from(guides.children).entries()) {
      const z = active?.index === i ? active.value : cuts[i];
      button.style.top = yFor(z) + "px";
      button.style.left = `min(${left}px, calc(100% - var(--cut-width) - 4px))`;
      button.dataset.label = z + " mm";
      button.toggleAttribute("data-inset", left > view.width - 90);
      button.setAttribute(
        "aria-label",
        "Adjust boundary " + (i + 1) + ", " + z + " mm",
      );
    }
  }
  function stopTracking() {
    if (!draggingCut) return;
    const { index, timer, request } = draggingCut;
    clearTimeout(timer);
    request?.abort();
    guides.children[index]?.classList.remove("moving");
    draggingCut = null;
  }
  function cancelTracking() {
    if (!draggingCut) return;
    const index = draggingCut.index;
    stopTracking();
    mesh = committed.mesh;
    renderedCuts = committed.cuts;
    tint(document, library);
    onTrack(index, cuts[index]);
    draw();
  }
  function requestDetails(drag) {
    if (
      drag.request ||
      drag.timer ||
      !drag.detailed ||
      renderedCuts[drag.index] === drag.value
    )
      return;
    drag.timer = setTimeout(async () => {
      drag.timer = null;
      if (draggingCut !== drag || renderedCuts[drag.index] === drag.value)
        return;
      const target = drag.value,
        request = new AbortController();
      drag.request = request;
      const levels = cuts.slice();
      levels[drag.index] = target;
      try {
        const bytes = await readMesh(
          { ...document, cuts: levels },
          request.signal,
        );
        if (draggingCut !== drag) return;
        // A reversal can outrun the exact relief rebuild. Only adopt a mesh
        // that moves the physical seam closer to the current pointer.
        if (
          Math.abs(target - drag.value) <=
          Math.abs(renderedCuts[drag.index] - drag.value)
        ) {
          mesh = decode(bytes);
          renderedCuts = levels;
          tint(document, library);
        }
      } catch {
        // The lightweight guide still works; the committed build reports errors.
      } finally {
        drag.request = null;
        if (draggingCut === drag && target !== drag.value) requestDetails(drag);
      }
    }, 90);
  }
  function setCuts(doc) {
    cuts = doc.cuts.slice();
    if (guides.children.length !== cuts.length) {
      stopTracking();
      pendingCut = null;
      focused = hovered = null;
      guides.replaceChildren();
      cuts.forEach((_, index) => addHandle(index));
    }
    if (pendingCut && cuts[pendingCut.index] === pendingCut.value)
      pendingCut = null;
    draw();
  }
  function addHandle(index) {
    const button = window.document.createElement("button");
    button.className = "design-cut";
    button.type = "button";
    button.onpointerenter = (e) => {
      if (e.pointerType !== "touch") {
        hovered = index;
        draw();
      }
    };
    button.onpointerleave = () => {
      if (hovered === index) {
        hovered = null;
        draw();
      }
    };
    button.onfocus = () => {
      focused = index;
      draw();
    };
    button.onblur = () => {
      if (focused === index) {
        focused = null;
        draw();
      }
    };
    function limit(value) {
      const layer = document.layer,
        min = (cuts[index - 1] || 0) + layer,
        max = (cuts[index + 1] ?? document.height) - layer;
      return +(
        Math.max(
          Math.ceil((min - 0.00001) / layer),
          Math.min(
            Math.floor((max + 0.00001) / layer),
            Math.round(value / layer),
          ),
        ) * layer
      ).toFixed(4);
    }
    button.onpointerdown = (e) => {
      if (e.button !== 0 || !view || draggingCut || pointer) return;
      e.stopPropagation();
      e.preventDefault();
      button.setPointerCapture(e.pointerId);
      const bands = bandsOf(document);
      const lower = bands[index],
        upper = bands[index + 1];
      const regions = document.regions.slice(
        lower.start,
        upper.start + upper.count,
      );
      draggingCut = {
        index,
        pointerId: e.pointerId,
        origin: e.clientY,
        start: cuts[index],
        value: cuts[index],
        detailed:
          lower.count !== upper.count ||
          regions.some((r) => r.surface || r.pattern || r.surface_inks),
      };
      button.classList.add("moving");
      draw();
    };
    function track(e) {
      const drag = draggingCut;
      if (drag?.index !== index || drag.pointerId !== e.pointerId) return;
      const z = limit(
        drag.start + (drag.origin - e.clientY) / (view.scale * view.up[2]),
      );
      if (z !== drag.value) {
        drag.value = z;
        onTrack(index, z);
        requestDetails(drag);
        draw();
      }
    }
    button.onpointermove = track;
    function commit(value) {
      if (value === cuts[index]) return;
      cuts[index] = value;
      pendingCut = { index, value };
      onCut(index, value);
      draw();
    }
    button.onpointerup = (e) => {
      if (draggingCut?.pointerId !== e.pointerId) return;
      e.stopPropagation();
      track(e);
      const value = draggingCut.value;
      if (value === cuts[index]) {
        cancelTracking();
        return;
      }
      stopTracking();
      commit(value);
    };
    button.onlostpointercapture = button.onpointercancel = (e) => {
      if (draggingCut?.pointerId === e.pointerId) cancelTracking();
    };
    button.onkeydown = (e) => {
      if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      commit(
        limit(cuts[index] + (e.key === "ArrowUp" ? 1 : -1) * document.layer),
      );
    };
    guides.append(button);
  }
  function escape(e) {
    if (e.key === "Escape" && draggingCut) {
      e.preventDefault();
      cancelTracking();
    }
  }
  window.addEventListener("keydown", escape);
  window.addEventListener("blur", cancelTracking);
  function section() {
    const active = activeCut();
    if (!active || renderedCuts[active.index] == null) return null;
    const { index, value } = active,
      from = renderedCuts[index];
    const bands = bandsOf(document);
    const added = bands[value > from ? index : index + 1];
    const removed = bands[value > from ? index + 1 : index];
    const tints = mesh.groups.map((g) => {
      const sector = g.region - removed.start;
      if (value === from || sector < 0 || sector >= removed.count) return null;
      const first = Math.floor((sector * added.count) / removed.count);
      const last = Math.ceil(((sector + 1) * added.count) / removed.count) - 1;
      // A swept wedge can span several colors. The exact live mesh resolves
      // those intersections while the cut contour continues to track the drag.
      if (first !== last) return null;
      const r = document.regions[added.start + first];
      return r && !r.pattern && !r.surface_inks
        ? filamentColor(r.filament)
        : null;
    });
    return {
      from: from - document.height / 2,
      to: value - document.height / 2,
      tints,
    };
  }
  function fallback(event) {
    event.preventDefault();
    engine.dispose();
    engine = surfaceRenderer(stage, fallback, true, true);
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
    const key = [
      width,
      height,
      az,
      el,
      zoom,
      document.width,
      document.height,
    ].join("/");
    if (key !== cameraKey) {
      cameraKey = key;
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
    }
    engine.draw(mesh, 1, view, colors, section());
    guidePositions();
  }
  function draw() {
    if (!frame) frame = requestAnimationFrame(paint);
  }
  function reset() {
    az = -0.24;
    el = stockElevation.get(document?.form) ?? 0.19;
    zoom = 1;
    draw();
  }
  stage.onpointerdown = (e) => {
    if (!mesh || pointer || draggingCut || e.button !== 0) return;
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
      const hit = pickSurface(
        mesh,
        view,
        1,
        e.clientX - rect.left,
        e.clientY - rect.top,
      );
      if (hit) {
        const region = mesh.groups[hit.role].region;
        onPick(region, chipFaceAt(document, region, hit.point));
      }
    }
  };
  stage.onlostpointercapture = stage.onpointercancel = () => {
    pointer = null;
  };
  stage.onwheel = (e) => {
    e.preventDefault();
    if (draggingCut) return;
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
  function filamentColor(id) {
    const hex = library.get(id)?.color || "#C4C0B8";
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  }
  function tint(doc, filaments) {
    if (!mesh) return;
    library = filaments;
    if (
      doc !== document &&
      document &&
      doc.regions.length === document.regions.length
    ) {
      document.regions = doc.regions.map((r) => ({ ...r }));
      document.band_repeats = doc.band_repeats;
      document.pattern_specs = doc.pattern_specs;
      document.face_inlays = doc.face_inlays;
    }
    colors = mesh.groups.map((g) => {
      const r = doc.regions[g.region];
      if (g.region < 0) {
        const face = g.region === -1 ? "front" : "back";
        return filamentColor(doc.face_inlays?.[face]?.filament ?? g.filament);
      }
      if (r?.surface_inks && !r.pattern && g.ink) {
        const local = r.surface_settings?.bindings || {};
        const ground = local.ground || r.filament;
        const relief = (local.relief ?? g.bindings?.relief) || ground;
        const crest = (local.crest ?? g.bindings?.crest) || relief;
        return filamentColor({ground, relief, crest}[g.ink]);
      }
      return filamentColor(
        r && !r.pattern && !r.surface_inks ? r.filament : g.filament,
      );
    });
    draw();
  }
  function decode(bytes) {
    const n = new DataView(bytes).getUint32(0, true);
    const meta = JSON.parse(
      new TextDecoder().decode(new Uint8Array(bytes, 4, n)),
    );
    return {
      solid: true,
      groups: meta.groups,
      vertices: new Float32Array(bytes, 4 + n, 6 * meta.vertices),
      indices: new Uint32Array(bytes, 4 + n + 24 * meta.vertices),
    };
  }
  return {
    update(bytes, doc, filaments) {
      mesh = decode(bytes);
      renderedCuts = doc.cuts.slice();
      committed = { mesh, cuts: renderedCuts };
      // Keep the visible topology stable while the inspector requests its successor.
      const newForm = document?.form !== doc.form;
      document = { ...doc, cuts: renderedCuts };
      if (newForm) reset();
      setCuts(doc);
      tint(doc, filaments);
    },
    tint,
    reset,
    dispose() {
      stopTracking();
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", cancelTracking);
      observer.disconnect();
      cancelAnimationFrame(frame);
      engine.dispose();
    },
  };
}
