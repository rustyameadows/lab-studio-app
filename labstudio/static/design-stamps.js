import { api, esc, notice } from "./ui.js";

import { artworkPath, editStampArtwork } from "./stamp-designer.js";

const shapes = { star: "Star", dot: "Dot", dome: "Sphere cap", heart: "Heart" };
const svg = "http://www.w3.org/2000/svg";
const tau = Math.PI * 2;
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const unit = (a) => {
  const length = Math.hypot(...a) || 1;
  return a.map((v) => v / length);
};
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function ring(shape) {
  const count = shape === "star" ? 10 : 60;
  const points = Array.from({ length: count }, (_, i) => {
    const t = (tau * i) / count;
    if (shape === "heart")
      return [
        16 * Math.sin(t) ** 3,
        13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t),
      ];
    const r = shape === "star" && i % 2 ? 0.225 : 0.5;
    return [-r * Math.sin(t), r * Math.cos(t)];
  });
  if (shape !== "heart") return points;
  const yy = points.map((p) => p[1]),
    mid = (Math.max(...yy) + Math.min(...yy)) / 2;
  return points.map(([x, y]) => [x / 32, (y - mid) / 32]);
}
const rings = Object.fromEntries(Object.keys(shapes).map((shape) => [shape, ring(shape)]));
function shapeLoops(shape, contours) {
  return shape === "custom" ? contours || [] : [rings[shape]];
}
function shapeIcon(shape, contours) {
  const path = artworkPath(shapeLoops(shape, contours), ([x,y]) => [12+x*19, 12-y*19]);
  const glint = shape === "dome" ? '<path class="stamp-glint" d="M6 12a6 6 0 0 1 6-6"/>' : "";
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="${path}"/>${glint}</svg>`;
}
function stampLocations(stamp) {
  return stamp.placements ?? (stamp.anchor ? [{anchor:stamp.anchor, normal:stamp.normal}] : []);
}
const impressions = s => stampLocations(s).length * s.repeat;
const counts = list => list.reduce((sum,s) => sum + impressions(s), 0);
const options = (items,selected) => items.map(([value,name]) =>
  `<option value="${esc(value)}" ${String(selected)===String(value) ? "selected" : ""}>${esc(name)}</option>`
).join("");

export function stampSummary(doc) {
  const stamps = doc.stamps || [], full = stamps.length >= 24 || counts(stamps) >= 64;
  const rows = stamps.map((stamp,index) => {
    const count = stampLocations(stamp).length;
    const detail = count>1 ? count+" placements" : (stamp.mode==="recessed" ? "Recessed" : "Raised") +
      (stamp.repeat>1 ? " × "+stamp.repeat : "");
    return `<button class="stamp-entry" type="button" data-stamp-index="${index}">
    ${shapeIcon(stamp.shape, stamp.contours)}<b>${esc(stamp.name)}</b><small>${detail}</small></button>`;
  }).join("");
  return `<section class="stamp-summary"><h3>Surface stamps<button type="button" class="text-action" id="stamp-add" ${full ? 'disabled title="Design stamp limit reached"' : ""}>Add stamp</button></h3>${rows}</section>`;
}

// Show a projected placement footprint. The committed preview uses the actual
// manifold geometry, including the curved surface under each repeated impression.
function guidePaths(d, doc, view) {
  const pos = d.anchor.map((a, i) => (i === 2 ? (a - 0.5) * doc.height : a * doc.width));
  const projection = (p) => [
    view.width / 2 + view.scale * dot(p, view.right),
    view.height / 2 - view.scale * dot(p, view.up),
  ];
  const rad = (d.rotation * Math.PI) / 180,
    cr = Math.cos(rad),
    sr = Math.sin(rad),
    paths = [];
  for (let i = 0; i < d.repeat; i++) {
    const a = (tau * i) / d.repeat,
      c = Math.cos(a),
      s = Math.sin(a);
    const around = ([x, y, z]) => [c * x - s * y, s * x + c * y, z];
    const origin = around(pos),
      n = around(d.normal);
    if (dot(n, view.eye) < 0.005) continue;
    const buildUp = Math.abs(n[2]) > 0.999 ? [-s, c, 0] : [0, 0, 1];
    const up = unit(buildUp.map((v, k) => v - dot(buildUp, n) * n[k])),
      right = cross(up, n);
    const outline = lift => artworkPath(shapeLoops(d.shape, d.contours), ([x,y]) => {
      const xx = (x*cr-y*sr)*d.size, yy = (x*sr+y*cr)*d.size;
      return projection(origin.map((v,k) => v + right[k]*xx + up[k]*yy + n[k]*lift));
    });
    paths.push('<path class="stamp-footprint" d="' + outline(0) + '"/>');
    const peak = origin.map((v, k) => v + (d.mode === "raised" ? 1 : -1) * d.depth * n[k]);
    if (d.shape !== "dome")
      paths.push('<path class="stamp-relief" d="' + outline(d.depth * (d.mode === "raised" ? 1 : -1)) + '"/>');
    else {
      const [x, y] = projection(peak);
      paths.push('<circle class="stamp-relief" cx="' + x + '" cy="' + y + '" r="2.5"/>');
    }
  }
  return paths.join("");
}

export function stampTool({ stage, pane, canvas, getDoc, filaments, refresh, apply, clearFocus, isUpdating, syncDock }) {
  const overlay = document.createElementNS(svg, "svg");
  overlay.classList.add("stamp-overlay");
  overlay.setAttribute("aria-hidden", "true");
  const marks = document.createElementNS(svg,"g"), guide = document.createElementNS(svg,"g");
  guide.classList.add("stamp-next");
  overlay.append(marks,guide);
  stage.append(overlay);
  const actions = document.createElement("footer");
  actions.className = "stamp-actions";
  let draft = null,
    initialDraft,
    originalId = null,
    previewHit = null,
    selected = -1,
    moving = false,
    applying = false,
    dragId = null,
    hoverFrame = 0,
    pointer = null;
  let operation = 0, shelf = [], shelfRequest = 0, shelfError = "";
  function chooseArtwork(item) {
    draft.shape = "custom";
    draft.name = item.name;
    draft.contours = item.contours;
    render();
    repaint();
  }
  async function loadShelf() {
    const request = ++shelfRequest;
    try {
      const response = await api("design/stamp-shapes");
      const {items} = await response.json();
      if (request !== shelfRequest) return;
      shelf = items;
      shelfError = "";
    } catch (error) {
      if (request !== shelfRequest) return;
      shelfError = error.message;
    }
    if (draft) renderShelf();
  }
  function renderShelf() {
    const shelfEl = pane.querySelector(".stamp-library");
    if (!shelfEl) return;
    const using = draft.shape === "custom" ? JSON.stringify(draft.contours) : "";
    shelfEl.innerHTML = shelf.map((item,i) => `<button type="button" class="stamp-entry" data-stamp-library="${i}"
      aria-pressed="${using === JSON.stringify(item.contours)}" title="${esc(item.source === "grid" ? "Grid drawing" : item.source)}">
      ${shapeIcon("custom", item.contours)}<b>${esc(item.name)}</b></button>`).join("");
    if (shelfError) {
      const error = document.createElement("p");
      error.className = "stamp-error";
      error.textContent = shelfError;
      shelfEl.append(error);
    }
    shelfEl.querySelectorAll("[data-stamp-library]").forEach(button => {
      button.onclick = () => chooseArtwork(shelf[Number(button.dataset.stampLibrary)]);
    });
  }
  let revision = 0, drawnRevision = -1, drawnView = null;
  const repaint = () => canvas.redrawOverlay();
  function redrawMarks() { revision++; repaint(); }
  function available() {
    return 64 - counts((getDoc().stamps || []).filter(s => s.id !== originalId));
  }
  function canAdd() { return draft && (draft.placements.length + 1) * draft.repeat <= available(); }
  const palette = new Map(filaments.map((f) => [f.id, f.color]));
  function location(hit) {
    const doc = getDoc();
    return {
      anchor: [hit.point[0] / doc.width, hit.point[1] / doc.width, hit.z / doc.height],
      normal: hit.normal,
    };
  }
  canvas.setOverlay((view) => {
    if (drawnView !== view || drawnRevision !== revision) {
      drawnView = view;
      drawnRevision = revision;
      const doc = getDoc();
      marks.innerHTML = draft && view ? draft.placements.map((place,i) =>
        `<g class="stamp-mark${i===selected ? " is-selected" : ""}">${guidePaths({...draft,...place},doc,view)}</g>`
      ).join("") : "";
    }
    const showGuide = draft && view && previewHit && (moving || canAdd());
    guide.innerHTML = showGuide ? guidePaths({...draft,...location(previewHit)},getDoc(),view) : "";
    overlay.toggleAttribute("data-moving",Boolean(moving && showGuide));
    overlay.style.setProperty("--stamp-color",palette.get(draft?.filament) || "#fec46c");
    overlay.dataset.mode = draft?.mode || "";
  });
  function clearHover() {
    pointer = null;
    stage.classList.remove("over-stamp-surface");
    previewHit = null;
    cancelAnimationFrame(hoverFrame);
    hoverFrame = 0;
    repaint();
  }
  function stop(e) { e.preventDefault(); e.stopImmediatePropagation(); }
  stage.addEventListener("pointerdown", e => {
    if (!draft || !e.isPrimary || dragId !== null) return;
    clearHover();
    if (e.button !== 0 || e.altKey) return;
    const hit = canvas.hitAt(e);
    if (!hit) return;
    stop(e);
    if (applying || isUpdating()) return;
    dragId = e.pointerId;
    stage.setPointerCapture(dragId);
    previewHit = hit;
    stage.classList.add("over-stamp-surface");
    repaint();
  },true);
  stage.addEventListener("pointermove", e => {
    if (!draft || !e.isPrimary) return;
    if (dragId !== null) {
      if (dragId !== e.pointerId) return;
      stop(e);
    } else if (e.buttons || e.pointerType === "touch") return;
    pointer = {clientX:e.clientX,clientY:e.clientY};
    if (!hoverFrame) hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      if (pointer) previewHit = canvas.hitAt(pointer);
      stage.classList.toggle("over-stamp-surface",!!previewHit);
      repaint();
    });
  },true);
  stage.addEventListener("pointerup", e => {
    if (dragId !== e.pointerId) return;
    stop(e);
    dragId = null;
    clearHover();
    if (!applying && !isUpdating()) pick(canvas.hitAt(e));
  },true);
  for (const event of ["pointercancel","lostpointercapture"]) stage.addEventListener(event,e => {
    if (dragId !== e.pointerId) return;
    dragId = null;
    clearHover();
  });
  stage.addEventListener("pointerleave", () => { if (dragId === null) clearHover(); });
  function close() {
    operation++;
    draft = null;
    if (dragId !== null && stage.hasPointerCapture(dragId)) stage.releasePointerCapture(dragId);
    dragId = null;
    stage.classList.remove("stamp-editing");
    originalId = null;
    applying = false;
    selected = -1;
    moving = false;
    revision++;
    clearHover();
    actions.remove();
    pane.closest(".design-panel").classList.remove("stamp-editing");
    syncDock();
  }
  function open(index) {
    const doc = getDoc(), stamps = doc.stamps || [], src = stamps[index];
    if (!src && (stamps.length>=24 || counts(stamps)>=64)) {
      notice("This design has reached its stamp limit.");
      return;
    }
    close();
    clearFocus();
    draft = src
      ? structuredClone(src)
      : {
          id: crypto.randomUUID(),
          name: "Star",
          shape: "star",
          mode: "raised",
          size: Math.max(1, Math.min(8, Math.round(doc.width * 0.16))),
          depth: 0.6,
          rotation: 0,
          repeat: 1,
          filament: 0,
        };
    draft.placements = stampLocations(draft);
    delete draft.anchor;
    delete draft.normal;
    selected = draft.placements.length-1;
    originalId = src?.id || null;
    initialDraft = JSON.stringify(draft);
    pane.closest(".design-panel").classList.add("stamp-editing");
    stage.classList.add("stamp-editing");
    pane.after(actions);
    syncDock();
    refresh();
    pane.scrollTop = 0;
    loadShelf();
  }
  function pick(hit) {
    if (!draft || !hit || Math.hypot(...hit.normal)<=0.9) return;
    if (moving) {
      draft.placements[selected] = location(hit);
    } else {
      if (!canAdd()) {
        actions.querySelector(".stamp-error").textContent = "The design can contain up to 64 stamp impressions, including copies.";
        return;
      }
      draft.placements.push(location(hit));
      selected = draft.placements.length-1;
    }
    moving = false;
    clearHover();
    render();
  }
  function render() {
    if (!draft) return false;
    const d = draft,
      list = getDoc().stamps || [];
    const n = d.placements.length;
    const limit = Math.min(24,Math.floor(available()/Math.max(n,1)));
    const shapeButtons = Object.entries(shapes).map(([key,name]) => `<button type="button" data-stamp-shape="${key}" aria-pressed="${key===d.shape}">${shapeIcon(key)}<span>${name}</span></button>`).join("");
    const field = (key,label,min,max,step="any") => `<label>${label}<input id="stamp-${key}" type="number" min="${min}" max="${max}" step="${step}" required value="${d[key]}"></label>`;
    const materials = [[0,"Match surface"],...filaments.map(f=>[f.id,f.name])];
    const position = n ? `Z ${(d.placements[selected].anchor[2]*getDoc().height).toFixed(2)} mm. ` : "";
    let placement = position + (n ? "Click another spot to add a placement." : "Click each spot to stamp. Drag the background to orbit.");
    if (!canAdd()) placement = "Placement limit reached for this design.";
    if (moving) placement = "Click the new spot for this placement.";
    pane.innerHTML = `<div class="stamp-editor">
      <button class="text-action stamp-back" type="button">← Inspector</button><h3>${originalId ? "Edit stamp" : "New stamp"}</h3>
      <form id="stamp-form">
        <fieldset class="stamp-shapes"><legend>Shape</legend>${shapeButtons}</fieldset>
        <section class="stamp-custom"><h4>My stamps</h4>
          <div class="stamp-library"></div>
          <div class="stamp-library-actions">
            <button type="button" class="secondary" id="stamp-create">Create stamp</button>
            <button type="button" class="secondary" id="stamp-import">Import SVG</button></div>
        </section>
        <label>Name<input id="stamp-name" maxlength="64" required value="${esc(d.name)}"></label>
        <div class="stamp-placement"><strong>Placements <span class="stamp-count" aria-live="polite">${n}</span></strong>
          <p id="stamp-instruction">${placement}</p>
          ${n ? `<select id="stamp-placement" aria-label="Selected placement">${options(d.placements.map((_,i)=>[i,"Placement "+(i+1)]),selected)}</select>
            <div class="stamp-placement-actions">
              <button id="stamp-move" type="button" class="secondary" aria-pressed="${moving}">${moving ? "Cancel move" : "Move"}</button>
              <button id="stamp-delete-placement" type="button" class="secondary">Remove placement</button></div>` : ""}
        </div>
        <label>Operation<select id="stamp-mode">${options([["raised","Raised"],["recessed","Recessed"]],d.mode)}</select></label>
        <div class="design-pair">${field("size",d.shape === "custom" ? "Longest side · mm" : "Width · mm",.8,40)}${field("depth",d.mode === "raised" ? "Height · mm" : "Depth · mm",.1,8)}</div>
        <div class="design-pair">${field("rotation","Rotation · °",-180,180)}${field("repeat","Around Z · copies",1,limit,1)}</div>
        ${d.mode === "raised" ? `<label>Stamp filament<color-select><select id="stamp-filament">${options(materials,d.filament)}</select></color-select></label>` : ""}
        ${originalId ? '<button class="text-action stamp-remove" type="button">Remove entire stamp</button>' : ""}
      </form></div>`;
    actions.inert = applying;
    actions.innerHTML = `<p class="stamp-error" role="alert"></p><button class="secondary" type="button" id="stamp-cancel">Cancel</button>
      <button class="primary" type="submit" form="stamp-form" id="stamp-apply" ${!n || moving ? "disabled" : ""}>${originalId ? "Apply changes" : "Add to design"}</button>`;
    const form = pane.querySelector("form"),
      find = id => pane.querySelector("#stamp-"+id) || actions.querySelector("#stamp-"+id);
    pane.querySelector(".stamp-back").onclick = find("cancel").onclick = () => {
      close();
      refresh();
    };
    renderShelf();
    for (const [id, mode] of [["create","draw"],["import","svg"]]) {
      find(id).onclick = () => editStampArtwork(mode, item => {
        if (draft !== d) return;
        shelf = [...shelf.filter(s => s.id !== item.id), item];
        chooseArtwork(item);
        loadShelf();
      });
    }
    if (n) {
      find("placement").onchange = e => {
        selected = Number(e.target.value);
        moving = false;
        clearHover();
        render();
        find("placement").focus({preventScroll:true});
      };
      find("move").onclick = () => {
        moving = !moving;
        clearHover();
        render();
        if (moving) stage.focus({preventScroll:true});
      };
      find("delete-placement").onclick = () => {
        d.placements.splice(selected,1);
        selected = Math.min(selected,d.placements.length-1);
        moving = false;
        clearHover();
        render();
      };
    }
    pane.querySelectorAll("[data-stamp-shape]").forEach(
      (button) =>
        (button.onclick = () => {
          if (!d.name.trim() || d.shape === "custom" || d.name === shapes[d.shape]) d.name = shapes[button.dataset.stampShape];
          d.shape = button.dataset.stampShape;
          delete d.contours;
          render();
          pane.querySelector(`[data-stamp-shape="${d.shape}"]`).focus({preventScroll:true});
          repaint();
        }),
    );
    find("name").oninput = (e) => {
      d.name = e.target.value;
    };
    find("mode").onchange = (e) => {
      d.mode = e.target.value;
      render();
      repaint();
    };
    if (find("filament"))
      find("filament").onchange = (e) => {
        d.filament = +e.target.value;
        repaint();
      };
    for (const key of ["size", "depth", "rotation", "repeat"])
      find(key).oninput = (e) => {
        if (e.target.checkValidity()) {
          d[key] = e.target.valueAsNumber;
          redrawMarks();
        }
      };
    async function commit(next) {
      if (applying) return;
      const seq = ++operation;
      applying = true;
      form.inert = actions.inert = true;
      find("apply").textContent = "Updating model…";
      try {
        await apply(next, () => operation === seq && pane.isConnected);
      } catch (error) {
        if (operation === seq) {
          applying = false;
          render();
          actions.querySelector(".stamp-error").textContent = error.message;
        }
      }
    }
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!d.placements.length || moving || !form.reportValidity()) return;
      const stamp = { ...d, name: d.name.trim(), filament: d.mode === "recessed" ? 0 : d.filament };
      if (!stamp.name) {
        find("name").focus();
        return;
      }
      if (originalId && initialDraft===JSON.stringify(d)) {
        close(); refresh(); return;
      }
      if (stamp.placements.length===1) {
        Object.assign(stamp,stamp.placements[0]);
        delete stamp.placements;
      }
      commit(originalId ? list.map((s) => (s.id === originalId ? stamp : s)) : [...list, stamp]);
    };
    if (originalId)
      pane.querySelector(".stamp-remove").onclick = () => commit(list.filter((s) => s.id !== originalId));
    redrawMarks();
    return true;
  }
  stage.closest(".design-workspace").addEventListener("keydown", (e) => {
    if (
      !draft ||
      e.defaultPrevented ||
      stage.closest("[data-slicing]") ||
      document.querySelector(".color-options")
    )
      return;
    if (e.key === "Escape") {
      close();
      refresh();
      e.preventDefault();
    }
    if (!applying && !isUpdating() && e.target === stage && e.key === "Enter") {
      const rect = stage.getBoundingClientRect();
      pick(canvas.hitAt({ clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }));
      e.preventDefault();
    }
  });
  return {
    open,
    close,
    render,
    get modified() { return !!draft && JSON.stringify(draft)!==initialDraft; },
    get active() {
      return !!draft;
    },
    bind() {
      pane.querySelector("#stamp-add").onclick = () => open();
      pane.querySelectorAll("[data-stamp-index]").forEach((b) => (b.onclick = () => open(+b.dataset.stampIndex)));
    },
  };
}
