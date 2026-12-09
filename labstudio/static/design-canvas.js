import { decodeDesignMesh, designColors, filamentColor } from "./design-mesh.js";
import { cameraBasis, cameraControl } from "./design-camera.js";
import { designViews } from "./design-views.js";
import { chipFaceAt } from "./design-face.js";
import { bandsOf } from "./design-bands.js";
import { designMasks } from "./mask-paint.js";
import { sliceRenderer } from "./slice-renderer.js";
import { surfaceRenderer } from "./surface-renderer.js";
import { pickSurface, regionVisible } from "./surface-pick.js";

// Show the face of the chip and the open mouths of the vessel starters.
const stockElevation = new Map([
  ["poker-chip", 0.56], ["vase", 0.32], ["espresso-cup", 0.42], ["pencil-cup", 0.42],
]);

export function designCanvas(stage, cameraRoot, onPick, onCut, onTrack, readMesh, onContext, canMoveCut) {
  let mesh,
    document,
    colors, baseColors, focusRange, focusMode, selectedStrokeId,
    view,
    frame = 0,
    pointer;
  let basis, viewName = "", zoom = 1, showRegions = false, orbitAssisted = true;
  const camera = cameraControl(cameraRoot, (next, name) => {
    if (draggingCut || pointer) return;
    basis = next;
    viewName = name;
    draw();
  });
  // Rotate about the screen axes. They stay independent even at the poles.
  function turn(a, b, angle) {
    viewName = "";
    const c = Math.cos(angle), s = Math.sin(angle);
    const first = basis[a], second = basis[b];
    basis[a] = first.map((v, i) => c*v - s*second[i]);
    basis[b] = second.map((v, i) => c*v + s*first[i]);
  }
  let roads, slice, overlay, paintListener;
  const views = designViews(stage);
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
    const sx = view.right[2], sy = -view.up[2];
    const length = Math.hypot(sx, sy);
    // At an end-on view, heights coincide on screen. Inspector fields remain available.
    guides.hidden = length < 0.14 || focusMode === "isolate";
    reference.hidden = !active || guides.hidden;
    if (guides.hidden) return;
    const sign = sy > 0 ? -1 : 1;
    const nx = -sy * sign / length, ny = sx * sign / length;
    const midpoint = z => {
      const d = (z - document.height / 2) * view.scale;
      return [view.width / 2 + sx*d, view.height / 2 + sy*d];
    };
    if (active) {
      const [x, y] = midpoint(active.value);
      const width = Math.hypot(view.width, view.height)*2;
      Object.assign(reference.style, {top:y+"px", left:(x-width/2)+"px",
        width:width+"px", transform:"rotate("+Math.atan2(ny,nx)+"rad)"});
    }
    const offset = document.width * view.scale * .54 + 12;
    for (const [i, button] of Array.from(guides.children).entries()) {
      const z = active?.index === i ? active.value : cuts[i];
      const [x, y] = midpoint(z);
      const left = Math.max(3, x + offset*nx);
      button.style.top = Math.max(12, Math.min(view.height-12, y + offset*ny)) + "px";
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
          mesh = decodeDesignMesh(bytes);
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
      if (canMoveCut && !canMoveCut(index)) return;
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
        x: e.clientX, y: e.clientY,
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
        drag.start + ((e.clientX-drag.x)*view.right[2] - (e.clientY-drag.y)*view.up[2]) /
          (view.scale * (view.right[2]**2 + view.up[2]**2)),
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
      if (canMoveCut && !canMoveCut(index)) return;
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
    if (focusMode === "isolate" || !active || renderedCuts[active.index] == null) return null;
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
        ? filamentColor(library, r.filament)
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
    const key = [width, height, ...basis.right, ...basis.up, viewName, zoom, showRegions,
      focusMode === "isolate" ? focusRange : "", document.width, document.height].join("/");
    if (key !== cameraKey) {
      cameraKey = key;
      camera.update(basis, viewName);
      view = {
        width, height, zoom, showRegions, ...basis, isolate:focusMode === "isolate" ? focusRange : null,
        scale:
          zoom *
          Math.min(
            (width * 0.68) / document.width,
            (height * 0.83) / Math.max(document.height, document.width * 0.85),
          ),
      };
    }
    paintListener?.(view, mesh, document);
    const cut = slice ? null : section();
    views.scene(mesh, document, colors, view, viewName, cut, Boolean(slice));
    if (slice) {
      roads.draw(view, slice.level, slice.end, slice.single, document.height);
      return;
    }
    engine.draw(mesh, 1, view, colors, cut);
    guidePositions();
    overlay?.(view);
  }
  function draw() {
    if (!frame) frame = requestAnimationFrame(paint);
  }
  function reset() {
    basis = slice?.single ? cameraBasis(0,Math.PI/2) : cameraBasis(-.24, stockElevation.get(document?.form) ?? .19);
    viewName = slice?.single ? "Top" : "";
    zoom = 1;
    draw();
  }
  function spinAroundBuildPlate(angle) {
    // Rotate every camera axis around model Z. Keeping each Z component
    // fixed preserves elevation and roll even when starting from isometric.
    const c = Math.cos(angle), s = Math.sin(angle);
    for (const axis of ["right", "up", "eye"]) {
      const [x, y, z] = basis[axis];
      basis[axis] = [c*x - s*y, s*x + c*y, z];
    }
    viewName = "";
  }
  const surfaceTool = () => stage.closest("[data-freehand], [data-painting]") || stage.classList.contains("stamp-editing");
  function endOrbit() {
    pointer = null;
    stage.classList.remove("camera-dragging");
    delete cameraRoot.dataset.orbitAxis;
  }
  window.addEventListener("blur", endOrbit);
  function bindOrbit(target, speed, onTap) {
    target.onpointerdown = (e) => {
      const rightOrbit = target === stage && e.button === 2 && surfaceTool();
      if (!e.isPrimary || !mesh || pointer || draggingCut || (e.button !== 0 && !rightOrbit)) return;
      pointer = {id:e.pointerId, x:e.clientX, y:e.clientY, moved:false,
        direction:orbitAssisted ? null : "free", face:e.target.dataset.face};
      target.setPointerCapture(e.pointerId);
    };
    function move(e) {
      if (e.pointerId !== pointer?.id) return;
      const dx = e.clientX - pointer.x, dy = e.clientY - pointer.y;
      const distance = Math.hypot(dx, dy);
      if (!pointer.moved && distance <= 4) return;
      pointer.moved = true;
      if (target === stage) stage.classList.add("camera-dragging");
      if (!pointer.direction) {
        // Keep the press origin until there is enough travel to distinguish
        // intent from hand jitter. Latch once, including a deliberate diagonal.
        if (distance < 10) return;
        const x = Math.abs(dx), y = Math.abs(dy);
        if (x >= y * 1.6) pointer.direction = "horizontal";
        else if (y >= x * 1.6) pointer.direction = "vertical";
        else if (distance >= 16) pointer.direction = "free";
        else return;
        if (pointer.direction !== "free") cameraRoot.dataset.orbitAxis = pointer.direction;
      }
      if (pointer.direction === "horizontal") {
        spinAroundBuildPlate(-dx * speed * .009);
      } else {
        if (pointer.direction === "free") turn("right", "eye", -dx * speed * .009);
        turn("up", "eye", dy * speed * .008);
      }
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      draw();
    }
    target.onpointermove = move;
    target.onpointerup = (e) => {
      if (e.pointerId !== pointer?.id) return;
      move(e);
      const {moved, face} = pointer;
      endOrbit();
      if (!moved) onTap(e, face);
    };
    target.onlostpointercapture = target.onpointercancel = (e) => {
      if (e.target === target && pointer?.id === e.pointerId) endOrbit();
    };
  }
  bindOrbit(camera.orbit, 2, (_e, face) => camera.snap(face));
  function hitAt(e) {
    if (!mesh || !view || stage.closest("[data-slicing]")) return null;
    const rect = stage.getBoundingClientRect();
    const hit = pickSurface(mesh, view, 1, (e.clientX-rect.left)*view.width/rect.width, (e.clientY-rect.top)*view.height/rect.height);
    if (!hit) return null;
    const {region,part,strokeId} = mesh.groups[hit.role];
    return {region, part, strokeId, point:hit.point, normal:hit.normal, eye:view.eye, face:chipFaceAt(document, region, hit.point), z:hit.point[2] + document.height / 2};
  }
  bindOrbit(stage, 1, e => { if (!surfaceTool() && !stage.closest("[data-slicing]")) onPick(hitAt(e)); });
  stage.oncontextmenu = e => {
    e.preventDefault();
    if (surfaceTool() || draggingCut || e.target.closest(".design-cut")) return;
    endOrbit();
    onContext(hitAt(e), e);
  };
  stage.onwheel = (e) => {
    e.preventDefault();
    if (draggingCut) return;
    zoom = Math.min(3, Math.max(0.55, zoom * Math.exp(-e.deltaY * 0.0015)));
    draw();
  };
  stage.onkeydown = (e) => {
    if (!mesh || draggingCut) return;
    if (e.key === "Home") reset();
    else if (e.key === "ArrowLeft") turn("right", "eye", -.18);
    else if (e.key === "ArrowRight") turn("right", "eye", .18);
    else if (e.key === "ArrowUp") turn("up", "eye", .12);
    else if (e.key === "ArrowDown") turn("up", "eye", -.12);
    else return;
    e.preventDefault();
    draw();
  };
  const observer = new ResizeObserver(draw);
  observer.observe(stage);
  function focusColors() {
    if (!baseColors) return;
    const strokeVisible = selectedStrokeId && mesh.groups.some(g => g.strokeId === selectedStrokeId);
    colors = strokeVisible || focusMode === "highlight" ? baseColors.map((rgb, i) => {
      const group = mesh.groups[i];
      const highlighted = strokeVisible ? group.strokeId === selectedStrokeId : regionVisible(group.region, focusRange);
      return highlighted ? rgb : [...rgb.map(c => .30 + c * .34), .48];
    }) : baseColors;
    draw();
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
    baseColors = designColors(mesh, doc, filaments);
    focusColors();
  }
  return {
    update(model, doc, filaments) {
      mesh = model;
      if (doc.surface_strokes?.length) {
        const start = doc.regions.length + designMasks(doc).length + (doc.stamps?.length || 0);
        for (const group of mesh.groups) group.strokeId = doc.surface_strokes[group.region-start]?.id;
      }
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
    hitAt,
    selectStroke(id) {
      if (selectedStrokeId === id) return;
      selectedStrokeId = id;
      focusColors();
    },
    pinView: views.pin,
    setOverlay(fn) { overlay=fn; },
    redrawOverlay() { overlay?.(view); },
    watchPaint(fn) {
      paintListener = fn;
      if (fn && view && mesh) fn(view,mesh,document);
    },
    reset,
    showSlice(study, level, end, single) {
      slice={level,end,single};
      roads??=sliceRenderer(stage,draw);
      roads.load(study);
      stage.classList.add("show-roads");
      draw();
    },
    clearSlice() {
      if (!slice) return;
      slice=null;
      stage.classList.remove("show-roads");
      draw();
    },
    setFocus(mode, range) {
      if (focusMode === mode && focusRange?.[0] === range?.[0] && focusRange?.[1] === range?.[1]) return;
      focusMode = mode;
      focusRange = range;
      focusColors();
    },
    setOrbitAssisted(value) { orbitAssisted = value; },
    showRegions(value) { showRegions = value; draw(); },
    dispose() {
      views.dispose();
      roads?.dispose();
      stopTracking();
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", cancelTracking);
      window.removeEventListener("blur", endOrbit);
      observer.disconnect();
      cancelAnimationFrame(frame);
      engine.dispose();
    },
  };
}
