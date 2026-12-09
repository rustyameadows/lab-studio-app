import { designMasks } from "./mask-paint.js";
import { freehandTool } from "./design-freehand.js";
import { openSurfaceMasks } from "./design-masks.js";
import {
  bandsOf,
  containingBand,
  resizeBands,
  planBands,
  applySequences,
  writeSequences,
} from "./design-bands.js";
import { defaultChipInlay, editChipFace, inlaysFit } from "./design-face.js";
import { openColorSelect } from "./color-select.js";
import { openRegionMenu } from "./design-region-menu.js";
import { isRelief, rolesFor } from "./surface-weave.js";
import { editRegionSurface } from "./design-surface.js";
import { editColorRepeat } from "./design-repeat.js";
import { api, esc, icon, q, modal, notice } from "./ui.js";
import { saveResponse } from "./download.js";
import { swatchProfile, profileRequest } from "./print-profiles.js";
import { fromCheck, scoreForColor } from "./pattern-designer.js";
import { bindStudy } from "./pattern-gallery.js";
import { slicePanel, sliceInspector, sliceRails, sliceTransport } from "./design-slice.js";
import { decodeDesignMesh } from "./design-mesh.js";
import { openSavedDesigns } from "./saved-designs.js";
import { importObjectFile, openObjectLibrary } from "./object-library.js";
import { designCollections, mergeCollectionChange } from "./design-collections.js";
import { designCanvas } from "./design-canvas.js";
import { stampTool, stampSummary } from "./design-stamps.js";
import { monsterControls, bindMonsterControls } from "./monster-controls.js";

import { designDock, brandLockup, bindDesignTools } from "./design-workspace.js";
import { replaceSwatch, editSwatchPattern } from "./design-swatch-edits.js";
import { designSwatches } from "./design-swatches.js";

const key = "lab-object-design-v1";

let leave;
export function leaveObjectDesign() {
  leave?.();
  leave = null;
}
const json = async (path, method, data) =>
  (await api(path, method, data)).json();
const option = (value, label, selected) =>
  `<option value="${esc(value)}" ${String(value) === String(selected) ? "selected" : ""}>${esc(label)}</option>`;
const blank = () => ({ filament: 0, surface: "", pattern: "" });
const snap = (n, layer) => +(Math.round(n / layer) * layer).toFixed(4);
const ref = (p) => p.id + "@" + p.revision;
const num = (id, label, value, min, max, step = 1) =>
  `<label>${label}<input id="${id}" type="number" min="${min}" max="${max}" step="${step}" value="${value}"></label>`;
const rgb = (color) =>
  [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
function nearest(filaments, hexes) {
  const pool = [...filaments];
  return hexes.map((hex) => {
    if (!pool.length) return 0;
    const target = rgb(hex);
    const dist = (f) =>
      rgb(f.color).reduce((n, c, i) => n + (c - target[i]) ** 2, 0);
    pool.sort((a, b) => dist(a) - dist(b));
    return pool.shift().id;
  });
}
function newObject(obj, filaments, demo = false) {
  const cuts = demo
    ? [snap(obj.height * 0.25, 0.2), snap(obj.height * 0.65, 0.2)]
    : [];
  const colors = demo
    ? nearest(
        filaments.filter((f) => f.material?.startsWith("PLA")).length >= 3
          ? filaments.filter((f) => f.material?.startsWith("PLA"))
          : filaments,
        ["#314d38", "#e6ebdf", "#af97bd"],
      )
    : [];
  const fit = Math.min(1, 150 / obj.width, 150 / obj.height);
  const design = {
    name: demo ? "Pawn study" : obj.name,
    form: obj.key,
    height: Math.max(Math.min(5, obj.height), +(obj.height * fit).toFixed(2)),
    width: Math.max(5, +(obj.width * fit).toFixed(2)),
    sectors: 1,
    rotation: 0,
    waist: 100,
    layer: 0.2,
    cuts,
    regions: Array.from({ length: cuts.length + 1 }, (_, i) => ({
      ...blank(),
      filament: colors[i] || 0,
    })),
    pattern_specs: {},
  };
  if (obj.parts?.length) {
    const sourceColors = [...new Set(obj.parts.map(p => p.color).filter(Boolean))];
    const pla = filaments.filter(f => f.material?.toUpperCase().startsWith("PLA"));
    const pool = pla.length ? pla : filaments;
    const ids = nearest(pool, sourceColors);
    const palette = new Map(sourceColors.map((hex, i) => [hex, ids[i] || nearest(pool, [hex])[0]]));
    design.layout = "parts";
    design.part_names = obj.parts.map(p => p.name);
    design.cuts = [];
    design.regions = obj.parts.map(p => ({...blank(), filament:palette.get(p.color) || 0}));
  }
  if (obj.key === "poker-chip") {
    const pla = filaments.filter(f => f.material?.toUpperCase().startsWith("PLA"));
    const [base] = nearest(pla.length ? pla : filaments, ["#28449C"]);
    const material = filaments.find(f => f.id === base)?.material;
    const compatible = pla.length ? pla : filaments.filter(f => f.material === material);
    const [spot] = nearest(compatible.filter(f => f.id !== base), ["#F5F1DF"]);
    const center = spot || base;
    design.face_inlays = {front:defaultChipInlay(center), back:defaultChipInlay(center)};
    design.cuts = [0.6, 2.6];
    design.band_sectors = [1, 24, 1];
    design.rotation = -7.5;
    design.regions = Array.from({length: 26}, () => ({...blank(), filament: base}));
    if (spot) {
      design.band_repeats = [[], [spot, base, base], []];
      applySequences(design);
    }
  }
  return design;
}
export async function showObjectDesign(state, returnTo) {
  const main = q("#main");
  const back = `<a class="design-exit" href="${esc(returnTo)}">${icon("arrow", 16)}Back</a>`;
  let alive = true,
    canvas,
    stamps,
    painter, freehand,
    closeGallery,
    collections, swatchesInUse,
    closeExplore,
    canvasMenuObserver,
    slicing,
    seq = 0,
    timer,
    controller;
  leave = () => {
    painter?.close();
    freehand?.close();
    alive = false;
    seq++;
    clearTimeout(timer);
    controller?.abort();
    collections?.close();
    closeGallery?.();
    closeExplore?.();
    canvasMenuObserver?.disconnect();
    swatchesInUse?.dispose();
    slicing?.dispose();
    stamps?.close();
    canvas?.dispose();
  };
  function message(markup) {
    main.innerHTML = `<section class="design-workspace design-pending" aria-label="Design editor">${back}${markup}</section>`;
  }
  message('<p role="status">Opening design editor…</p>');
  try {
    const [catalog, profiles, patterns, studies] = await Promise.all(
      [
        "design",
        "surfaces/profiles",
        "surfaces/patterns",
        "surfaces/patterns/collection",
      ].map((p) => json(p)),
    );
    if (!alive) return;
    const filaments = state.filaments;
    const findObject = form => catalog.objects.find(o => o.key === form) || catalog.archived_objects?.find(o => o.key === form);
    const library = new Map(filaments.map((f) => [f.id, f]));
    const checks = filaments.length
      ? profiles
          .filter((p) => p.kind === "layered_check")
          .map((p) => ({
            key: "study-check-" + p.id + "-" + p.revision,
            spec: fromCheck(p, filaments),
          }))
      : [];
    const finishes = profiles.filter((p) => p.kind !== "layered_check");
    const revisions = new Map(profiles.map(p => [ref(p), p]));
    const loadingRevisions = new Set();
    let editingSurface = false, editingFace, paintUse, lastEditGroup, workspaceTools;
    let doc;
    try {
      doc = JSON.parse(sessionStorage.getItem(key));
    } catch {}
    if (!doc || !findObject(doc.form))
      doc = newObject(catalog.objects[0], filaments, true);
    let active = 0,
      dirty = sessionStorage.getItem(key + "-dirty") === "true";
    const saved = doc.id && catalog.designs.find(entry => entry.id === doc.id);
    if (!dirty && saved && saved.revision !== doc.revision) {
      doc = await json("design/documents/" + saved.id);
      if (!alive) return;
    }
    let repeatPreview, focusMode = null, focusScope = "region";
    const undo = [],
      redo = [];
    main.innerHTML = `<div class="design-workspace" role="region" aria-label="Design editor">
      <section class="design-stage" aria-label="Object viewport">
        <header class="design-stage-head">
          <div class="design-navigation">${brandLockup}</div>
          <h1 id="design-title"></h1>
          <div class="design-view-tools">
            <button id="design-show-all" hidden title="Show whole model">${icon("x", 15)}<span>Show all</span></button>
            <button id="design-regions" aria-pressed="false" title="Show region boundaries">${icon("regions", 16)}<span>Regions</span></button>
            <button id="design-slice" aria-pressed="false" title="Slice preview">${icon("bench",16)}<span>Slice preview</span></button>
            <button id="design-canvas-settings" popovertarget="canvas-settings" title="Canvas settings">${icon("sliders", 16)}<span>Canvas</span></button>
            <div id="canvas-settings" popover role="group" aria-label="Canvas settings">
              <div class="canvas-orbit-mode" role="radiogroup" aria-labelledby="canvas-orbit-label">
                <span id="canvas-orbit-label">Orbit</span>
                <div class="canvas-orbit-options">
                  <label><input type="radio" name="canvas-orbit" value="assisted" checked><span>Assisted</span></label>
                  <label><input type="radio" name="canvas-orbit" value="free"><span>Free</span></label>
                </div>
              </div>
              <label>Background<input id="canvas-color" type="color" value="#f7f7f5"></label>
              <label>Pattern<select id="canvas-pattern"><option value="dots">Dots</option><option value="grid">Grid</option><option value="plain">Plain</option></select></label>
              <button id="design-fit">${icon("rotate", 15)} Reset view</button>
            </div>
          </div>
        </header>
        <div class="design-back-row">${back}</div>
        <div id="design-model" tabindex="0" role="group" aria-label="3D object. Drag or use arrow keys to rotate. Click to highlight a region. Right-click for region actions."><output id="design-status" role="status"></output></div>
        <div id="design-region-menu" popover role="group" aria-label="Region actions"></div>
        ${sliceRails}
        <footer class="design-stage-foot">
          <div class="design-readout"><span id="design-measures"></span><span id="design-focus-caption" role="status"></span></div>
          ${sliceTransport}
          <div class="design-camera" role="group" aria-label="Camera controls"></div>
        </footer>
        <div class="design-in-use" aria-label="Swatches in this design" role="group"></div>
        ${designDock}
      </section>
      <aside class="design-panel" aria-label="Object properties">
        <header class="design-panel-head"><h2>Inspector</h2>
          <div class="design-history">
            <button id="design-undo" aria-label="Undo" title="Undo">${icon("undo", 17)}</button>
            <button id="design-redo" aria-label="Redo" title="Redo">${icon("redo", 17)}</button>
          </div>
        </header>
        <div id="design-panel-body">
          <div id="design-inspector"></div>${sliceInspector}
          <footer class="design-panel-actions"><button id="design-save" class="secondary">Save design</button>
          <button id="design-export" class="primary">Export 3MF</button></footer>
        </div>
      </aside></div>`;
    const pane = q("#design-inspector"),
      status = q("#design-status");
    async function readMesh(recipe, signal) {
      const res = await fetch("/api/v1/design/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(recipe),
        signal,
      });
      if (!res.ok) throw Error((await res.json()).error);
      return res.arrayBuffer();
    }
    canvas = designCanvas(
      q("#design-model"),
      q(".design-camera", main),
      async hit => {
        if (status.textContent) return;
        if (!hit) { clearFocus(); return; }
        if (selectDetail(hit.region)) return;
        // Untreated masks can share the base material and have no separate display volume.
        if (doc.regions.length===1 && !doc.part_names?.length && (doc.surface_masks?.regions?.length || doc.form==="fused-monster")) {
          const current=doc;
          try {
            const {readMaskSource,maskAtPoint}=await import("./mask-source.js");
            const source=await readMaskSource(current);
            if(current!==doc || !stage.isConnected)return;
            const id=maskAtPoint(source,current.surface_masks?.regions||source.reference_regions||[],hit.point,hit.eye);
            if(id){paintMasks(id);return;}
          } catch(error){notice(error.message);}
        }
        selectHit(hit);
        setFocus(focusMode || "highlight", editingFace && doc.face_inlays?.[editingFace] ? "face" : "region");
      },
      (i, z) => {
        if (i < doc.cuts.length) change(() => (doc.cuts[i] = z));
      },
      (index, value) => {
        const band = containingBand(bandsOf(doc), active).index;
        const input =
          band === index
            ? q("#band-to", pane)
            : band === index + 1
              ? q("#band-from", pane)
              : null;
        if (input) input.value = value;
      },
      readMesh,
      (hit, event) => {
        if (status.textContent || stamps?.active || workspace.hasAttribute("data-slicing")) return;
        const origin = {x:event.clientX, y:event.clientY};
        if (!hit || hit.region >= doc.regions.length) {
          openRegionMenu(menu, origin, {heading:hit ? "Surface detail" : "Canvas", pin:canvas.pinView,
            detail:hit ? () => selectDetail(hit.region) : null});
          return;
        }
        const keepBand = focusScope === "band" && focusMode === "isolate";
        if (selectDetail(hit.region)) return;
        selectHit(hit);
        setFocus(focusMode || "highlight", editingFace && doc.face_inlays?.[editingFace] ? "face" :
          keepBand ? "band" : "region");
        regionMenu(origin, hit.z);
      },
      index => {
        const linked = collections?.linkFor("cut", index);
        if (linked) notice("This boundary follows “" + linked.name + "”. Edit it in Collections.");
        return !linked;
      },
    );
    const workspace = q(".design-workspace", main);
    slicing = slicePanel(workspace, canvas, state, () => doc, paint => change(() => { doc.slice_paint = paint; }));
    const regionButton = q("#design-regions", main);
    const background = q("#canvas-color", main);
    const pattern = q("#canvas-pattern", main);
    const orbitOptions = q(".canvas-orbit-options", main);
    const freeOrbit = q('input[value="free"]', orbitOptions);
    let viewPrefs = {};
    try { viewPrefs = JSON.parse(localStorage.getItem("lab-design-canvas")) || {}; } catch {}
    if (/^#[0-9a-f]{6}$/i.test(viewPrefs.color)) background.value = viewPrefs.color;
    if (["dots", "grid", "plain"].includes(viewPrefs.pattern)) pattern.value = viewPrefs.pattern;
    freeOrbit.checked = viewPrefs.orbit === "free";
    function applyCanvas() {
      const hex = background.value;
      const [r,g,b] = rgb(hex);
      workspace.style.setProperty("--canvas-color", hex);
      workspace.toggleAttribute("data-dark", .299*r + .587*g + .114*b < 140);
      workspace.dataset.pattern = pattern.value;
      regionButton.setAttribute("aria-pressed", String(viewPrefs.regions === true));
      canvas.setOrbitAssisted(!freeOrbit.checked);
      canvas.showRegions(viewPrefs.regions === true);
    }
    function saveCanvas() {
      viewPrefs = {color:background.value, pattern:pattern.value, regions:viewPrefs.regions === true,
        orbit:freeOrbit.checked ? "free" : "assisted"};
      try { localStorage.setItem("lab-design-canvas", JSON.stringify(viewPrefs)); } catch {}
      applyCanvas();
    }
    applyCanvas();
    background.oninput = applyCanvas;
    background.onchange = pattern.onchange = orbitOptions.onchange = saveCanvas;
    regionButton.onclick = () => { viewPrefs.regions = !viewPrefs.regions; saveCanvas(); };
    const settings = q("#canvas-settings", main);
    function positionCanvasMenu() {
      const rect = q("#design-canvas-settings", main).getBoundingClientRect();
      settings.style.top = rect.bottom + 4 + "px";
      settings.style.right = Math.max(8, document.documentElement.clientWidth - rect.right) + "px";
    }
    settings.addEventListener("beforetoggle", e => {
      if (e.newState === "open") positionCanvasMenu();
    });
    canvasMenuObserver = new ResizeObserver(() => {
      if (settings.matches(":popover-open")) positionCanvasMenu();
    });
    canvasMenuObserver.observe(workspace);
    function persist() {
      try {
        sessionStorage.setItem(key, JSON.stringify(doc));
        sessionStorage.setItem(key + "-dirty", String(dirty));
      } catch {}
    }
    let queuedMesh, meshReady = false;
    // A slider can change faster than an exact multicolor solid can be split.
    // Keep one rebuild running and collapse intervening values to the latest.
    async function buildPreview() {
      if (!alive || controller || !meshReady || !queuedMesh) return;
      const job = queuedMesh;
      queuedMesh = null;
      meshReady = false;
      controller = new AbortController();
      try {
        const bytes = await readMesh(job.recipe, controller.signal);
        if (alive && seq === job.id) {
          canvas.update(decodeDesignMesh(bytes), job.recipe, library);
          canvas.tint(repeatPreview || doc, library);
          status.textContent = "";
        }
      } catch (e) {
        if (alive && seq === job.id && e.name !== "AbortError") {
          geometryKey = null;
          status.textContent = e.message;
        }
      } finally {
        controller = null;
        if (alive && meshReady) buildPreview();
      }
    }
    let geometryKey;
    function useExteriorPreview() {
      return focusMode!=="isolate" && !!doc.surface_masks && doc.cuts.length>0 &&
        doc.regions.some(r=>r.pattern);
    }
    function preview(savedMesh) {
      const hasFaces = !!doc.surface_strokes?.length || !!doc.stamps?.length || !!doc.slice_paint?.length || doc.layout === "parts" || !!doc.surface_masks || !!doc.part_masks || Object.keys(doc.face_inlays || {}).length > 0;
      const regions = doc.regions.map(r => {
        if (hasFaces || r.pattern || !isRelief(revisions.get(r.surface)?.kind)) return r;
        const {bindings, ...settings} = r.surface_settings || {};
        return {...r, filament:0, surface_inks:false, surface_settings:settings};
      });
      const exteriorOnly=useExteriorPreview();
      // Painted ink has its own mesh group. Only erasing or overlapping slice paint
      // changes those volumes when switching a stroke's filament.
      const strokes = doc.slice_paint?.length ? doc.surface_strokes :
        doc.surface_strokes?.map(s=>({...s,filament:!!s.filament}));
      const key = JSON.stringify([exteriorOnly, doc.form, doc.monster_shape, doc.width, doc.height, doc.layer, doc.waist, doc.cuts,
        doc.layout, doc.sectors, doc.band_sectors, doc.rotation, regions, doc.pattern_specs, doc.face_inlays, doc.surface_masks, doc.part_masks, doc.stamps, strokes, doc.slice_paint]);
      if (savedMesh) {
        seq++;
        clearTimeout(timer);
        queuedMesh = null;
        meshReady = false;
        geometryKey = key;
        canvas.update(savedMesh, doc, library);
        status.textContent = "";
        return;
      }
      if (key === geometryKey) { canvas.tint(doc, library); return; }
      geometryKey = key;
      const recipe=structuredClone(doc);
      if(exteriorOnly)recipe.preview_exterior_only=true;
      queuedMesh = {id: ++seq, recipe};
      meshReady = false;
      clearTimeout(timer);
      status.textContent = "Updating model…";
      timer = setTimeout(() => { meshReady = true; buildPreview(); }, 80);
    }
    function regionSummary() {
      const count = doc.regions.length;
      const masks = designMasks(doc).length;
      const label = doc.layout === "parts" ? "part" : masks && count === 1 ? "base region" : "region";
      const base = count + " " + label + (count === 1 ? "" : "s");
      const countStrokes=doc.surface_strokes?.length||0;
      return [base, masks && masks+" painted surface"+(masks===1?"":"s"), countStrokes && countStrokes+" stroke"+(countStrokes===1?"":"s")].filter(Boolean).join(" · ");
    }
    function loadUsedSurfaceRevisions() {
      const refs = new Set([...doc.regions, ...designMasks(doc).map(m=>m.region)].map(r=>r.surface).filter(Boolean));
      for (const key of refs) {
        if (revisions.has(key) || loadingRevisions.has(key)) continue;
        loadingRevisions.add(key);
        const [id,revision] = key.split("@");
        json("surfaces/profiles/"+id+"?revision="+revision).then(profile=>{
          revisions.set(key,profile);
          if (!alive) return;
          swatchesInUse?.update(doc);
          if (doc.regions[active]?.surface===key) inspector();
        }).catch(e=>{if(alive)notice(e.message);}).finally(()=>loadingRevisions.delete(key));
      }
    }
    function refresh(rebuild = true, rebuildInspector = true, savedMesh) {
      collections?.syncButton();
      const title = q("#design-title");
      title.textContent = title.title = doc.name;
      q("#design-measures").textContent =
        `${doc.width} × ${doc.height} mm　·　${regionSummary()}`;
      q("#design-undo").disabled = !undo.length;
      q("#design-redo").disabled = !redo.length;
      active = Math.max(0, Math.min(active, doc.regions.length - 1));
      syncFocus();
      loadUsedSurfaceRevisions();
      swatchesInUse?.update(doc);
      workspaceTools?.sync();
      if (rebuildInspector) inspector();
      persist();
      if (rebuild) preview(savedMesh);
      else canvas.tint(doc, library);
    }
    function change(fn, geometry = true, rebuildInspector = true, group) {
      const before = JSON.stringify(doc);
      const previousActive = active;
      fn();
      applySequences(doc);
      const linked = collections?.incompatibleLink(doc);
      if (linked) {
        doc = JSON.parse(before);
        active = previousActive;
        inspector();
        notice("This change would override “" + linked + "”. Edit or unlink the collection variable first.");
        return;
      }
      if (before === JSON.stringify(doc)) return;
      if (!group || lastEditGroup !== group) undo.push(before);
      lastEditGroup = group;
      if (undo.length > 35) undo.shift();
      redo.length = 0;
      dirty = true;
      refresh(geometry, rebuildInspector);
    }
    function historyStep(from, to) {
      if (!from.length) return;
      paintUse = null;
      stamps.close();
      lastEditGroup = null;
      to.push(JSON.stringify(doc));
      const previousLayout = bandsOf(doc).map(band => band.count);
      doc = JSON.parse(from.pop());
      const layout = bandsOf(doc);
      if (layout.length !== previousLayout.length || layout.some((band, i) => band.count !== previousLayout[i]))
        focusMode = null;
      dirty = true;
      refresh();
    }
    function replaceDoc(next, mesh) {
      paintUse = null;
      painter?.close();
      freehand.close();workspaceTools?.indicate("select");
      slicing.close();
      stamps.close();
      undo.length = redo.length = 0;
      dirty = false;
      active = 0;
      editingSurface = false;
      editingFace = null;
      doc = next;
      focusMode = null;
      canvas.reset();
      q("#dialog").close();
      refresh(true, true, mesh);
    }
    function reshape(number, allSectors, selectedBand, localSectors) {
      const spans = planBands(doc, number);
      if (!spans) {
        notice("Each band needs at least one print layer. The model can have up to 96 regions.");
        inspector();
        return;
      }
      const cuts = spans.slice(0, -1).map(span => span.to);
      const sources = spans.map(span => span.source);
      const counts = sources.map(
        (source, i) =>
          allSectors ?? (i === selectedBand ? localSectors : source.count),
      );
      if (
        counts.reduce((sum, n) => sum + n, 0) > 96 ||
        !validCuts(cuts, doc.height, doc.layer)
      ) {
        notice("Use up to 96 regions, at least one layer high each.");
        inspector();
        return;
      }
      change(() => {
        active = resizeBands(doc, cuts, sources, counts, active);
      });
    }
    const menu = q("#design-region-menu", main);
    const restore = q("#design-show-all", main);
    const stage = q("#design-model", main);
    stamps = stampTool({
      syncDock:()=>workspaceTools?.sync(),
      isUpdating:()=>Boolean(status.textContent),
      stage, pane, canvas, getDoc:() => doc, filaments, refresh:inspector, clearFocus,
      async apply(next, current) {
        const recipe = { ...doc, stamps:next };
        const mesh = decodeDesignMesh(await readMesh(recipe));
        if (!current()) return;
        stamps.close();
        if (JSON.stringify(doc.stamps) === JSON.stringify(next)) { inspector(); return; }
        change(() => { doc.stamps=next; }, false);
        preview(mesh);
      },
    });
    freehand = freehandTool({stage,pane,canvas,getDoc:()=>doc,filaments,selectedPart:()=>active,change,
      faceMode:part=>paintMasks(undefined,"brush",doc.layout==="parts"?(part??active):null)});
    function openBrush(stroke) {
      paintUse = null;
      if(painter && !painter.finish())return;
      stamps.close();clearFocus();workspaceTools?.indicate("brush");freehand.open(stroke);
    }
    function selectDetail(region) {
      if (region < doc.regions.length) return false;
      const index = region-doc.regions.length, masks = designMasks(doc);
      if (index < masks.length) paintMasks(masks[index].region.id,undefined,masks[index].part);
      else if (index-masks.length < (doc.stamps?.length||0)) stamps.open(index-masks.length);
      else {
        const stroke=doc.surface_strokes?.[index-masks.length-(doc.stamps?.length||0)];
        if(stroke)openBrush(stroke);
      }
      return true;
    }
    function paintMasks(selectedId, tool, part=doc.layout==="parts"?active:null, focusField) {
      paintUse = null;
      freehand.close();
      if(painter && painter.part===part && !selectedId) {if(tool)painter.setTool(tool);return;}
      if(painter && !painter.finish())return;
      if(part!==null)active=part;
      stamps.close();clearFocus();
      painter=openSurfaceMasks({doc,filaments,surfaces:finishes,patterns,studies,selectedId,
        initialTool:tool,camera:canvas,stage,pane,part,focusField,
        changePart:(next,t)=>paintMasks(undefined,t,next),
        onTool:t=>workspaceTools?.indicate(["brush","fill","lasso"].includes(t)?t:"paint"),
        onClose(){painter=null;workspaceTools?.indicate("select");inspector();},
        apply(masks,specs){change(()=>{
          if(part===null)doc.surface_masks=masks;
          else {
            const entries={...doc.part_masks};
            if(masks)entries[part]=masks;else delete entries[part];
            doc.part_masks=entries;
          }
          if(specs)doc.pattern_specs=specs;
        });}
      });
    }
    function selectHit({region, face, z}) {
      paintUse = null;
      editingFace = face;
      editingSurface = false;
      active = region >= 0 ? region : (bandsOf(doc).find(b => z <= b.to) || bandsOf(doc).at(-1)).start;
      inspector();
    }
    function syncFocus() {
      const band = containingBand(bandsOf(doc), active);
      if (focusScope === "face" && !doc.face_inlays?.[editingFace]) focusMode = null;
      if (focusMode && focusScope !== "face" && !Object.keys(doc.face_inlays || {}).length &&
          (doc.regions.length === 1 || (focusScope === "band" && !doc.cuts.length))) focusMode = null;
      const id = focusScope === "face" ? (editingFace === "front" ? -1 : -2) : active;
      const range = focusScope === "band" ? [band.start, band.start + band.count] : [id, id + 1];
      canvas.setFocus(focusMode, focusMode ? range : null);
      restore.hidden = !focusMode;
      const name = doc.part_names?.[active] || (focusScope === "face" ? editingFace + " inlay" :
        focusScope === "band" || band.count === 1 ? "band " + (band.index + 1) :
        "band " + (band.index + 1) + ", sector " + (active - band.start + 1));
      const caption = q("#design-focus-caption", main);
      caption.textContent = focusMode ? name[0].toUpperCase() + name.slice(1) +
        (focusMode === "isolate" ? " isolated" : " highlighted") : "";
    }
    function setFocus(mode, scope) {
      const previous=useExteriorPreview();
      focusMode = mode;
      focusScope = scope;
      syncFocus();
      if(previous!==useExteriorPreview())preview();
    }
    function clearFocus() { setFocus(null, "region"); }
    restore.onclick = () => { clearFocus(); stage.focus({preventScroll:true}); };
    workspace.addEventListener("keydown", e => {
      if (workspace.hasAttribute("data-slicing")) return;
      if (e.key === "Escape" && focusMode && !e.defaultPrevented && !main.querySelector(":popover-open") &&
          !e.target.closest("input,select") && !main.querySelector(".design-cut.moving")) {
        clearFocus();
      }
      if (e.target === stage && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) {
        e.preventDefault();
        const rect = stage.getBoundingClientRect();
        regionMenu({x:rect.x + rect.width/2, y:rect.y + rect.height/2});
      }
    });
    function regionMenu(anchor, z) {
      const band = containingBand(bandsOf(doc), active);
      const sector = active - band.start;
      const region = doc.regions[active];
      const face = editingFace;
      const hasFace = face && doc.face_inlays?.[face];
      const bandName = "Band " + (band.index + 1);
      const sectorName = "Sector " + (sector + 1);
      const faceName = face === "front" ? "Front inlay" : "Back inlay";
      const part = doc.part_names?.[active];
      const scopes = part ? [["region", part]] : hasFace ? [["face", faceName]] : band.count === 1 ? [["region", bandName]] :
        [["region", sectorName], ["band", bandName]];
      const height = snap(z ?? (band.from + band.to) / 2, doc.layer);
      const spans = planBands(doc, doc.cuts.length + 2, {index:band.index, z:height});
      const pattern = doc.pattern_specs[region.pattern] || patterns.find(p => ref(p) === region.pattern);
      const profile = revisions.get(region.surface);
      let inks = [{label:"Change filament…", selector:face ? "#face-filament" : "#region-filament"}];
      if (!face && pattern) inks = pattern.palette.map((_, i) =>
        ({label:"Change ink " + (i + 1) + "…", selector:'[data-ink="' + i + '"]'}));
      else if (!face && region.surface_inks && profile) inks = rolesFor(profile).map(([role, label]) =>
        ({label:"Change " + label.toLowerCase() + " filament…", selector:"#design-ink-" + role, surface:true}));
      openRegionMenu(menu, anchor, {
        heading:part || (face ? faceName : bandName + (band.count > 1 ? " · " + sectorName : "")),
        scopes, mode:focusMode, scope:focusScope, inks, pin:canvas.pinView,
        split:part ? null : {z:height, allowed:!!spans, reason:doc.cuts.length >= 47 || doc.regions.length + band.count > 96 ?
          "The model limit is 48 bands and 96 regions." : "Choose a point at least one print layer inside the band."},
        focus:(mode, scope) => { setFocus(mode, scope); stage.focus({preventScroll:true}); },
        choose:ink => {
          editingSurface = !!ink.surface;
          inspector();
          const field = q(ink.selector, pane);
          if (!field) return;
          field.scrollIntoView({block:"nearest", behavior:"instant"});
          requestAnimationFrame(() => { if (field.isConnected) openColorSelect(field); });
        },
        divide:() => {
          if (!spans) return;
          change(() => {
            const cuts = spans.slice(0,-1).map(span => span.to);
            resizeBands(doc, cuts, spans.map(span => span.source), spans.map(span => span.source.count), active);
            active = band.start + band.count + sector;
            editingFace = null;
            editingSurface = false;
            focusMode = focusMode || "highlight";
            focusScope = "band";
          });
        },
      });
    }
    const colorOf = (r) => library.get((r.surface_inks && r.surface_settings?.bindings?.ground) || r.filament)?.color || "#C4C0B8";
    function inspector() {
      if (painter) return;
      if (freehand?.render() || stamps.render()) return;
      if (paintUse) {
        const stroke = doc.slice_paint?.[paintUse.id];
        if (stroke) {
          pane.innerHTML = `<section><button type="button" class="text-action" id="paint-use-back">← Inspector</button>
            <h3>${esc(paintUse.label)}</h3><label>Filament<color-select><select id="paint-use-filament">
            ${filaments.map(f=>option(f.id,f.name,stroke.filament)).join("")}</select></color-select></label></section>`;
          q("#paint-use-filament",pane).onchange = e => change(()=>{stroke.filament=Number(e.target.value);});
          q("#paint-use-back",pane).onclick = () => { paintUse=null; inspector(); };
          return;
        }
        paintUse=null;
      }
      if (editingFace && doc.form === "poker-chip") {
        editChipFace(pane, doc, editingFace, filaments, change, side => {
          editingFace = side;
          setFocus(side && doc.face_inlays?.[side] ? (focusMode || "highlight") : null, side ? "face" : "region");
          inspector();
          q(side ? "#face-filament" : "#design-face", pane)?.focus({preventScroll:true});
        });
        return;
      }
      const bands = bandsOf(doc),
        current = containingBand(bands, active);
      const band = current.index,
        sector = active - current.start;
      const r = doc.regions[active],
        obj = findObject(doc.form);
      const surf = revisions.get(r.surface);
      const editable = surf && surf.kind !== "smooth";
      if (editingSurface && editable) {
        const focused = pane.contains(document.activeElement) ? document.activeElement.id : "";
        const scroll = pane.scrollTop;
        editRegionSurface(pane, surf, r, filaments,
          doc.part_names?.[active] || (current.count === 1 ? "Band " + (band + 1) : "Band " + (band + 1) + " · Sector " + (sector + 1)), {
          commit: (next, keepControls = false, group) => change(() => { doc.regions[active] = next; }, true, !keepControls, group),
          back: () => {
            editingSurface = false;
            inspector();
            q("#adjust-region-surface", pane)?.focus({preventScroll:true});
          },
        });
        if (focused) document.getElementById(focused)?.focus({preventScroll:true});
        pane.scrollTop = scroll;
        return;
      }
      editingSurface = false;
      const selectedPattern =
        doc.pattern_specs[r.pattern] ||
        patterns.find((p) => ref(p) === r.pattern);
      const swatches = doc.regions
        .slice(current.start, current.start + current.count)
        .map((item, i) => {
          const inks = doc.pattern_specs[item.pattern]?.palette;
          const fill = inks?.length
            ? library.get(inks[0])?.color || "#bbb"
            : colorOf(item);
          return `<button class="region-chip" style="--chip:${esc(fill)}" data-region="${current.start + i}" aria-pressed="${sector === i}" aria-label="Sector ${i + 1}"><i></i>${i + 1}</button>`;
        })
        .join("");
      const savedOptions = patterns
        .map((p) => option(ref(p), p.name, r.pattern))
        .join("");
      const oldOption =
        r.pattern &&
        !checks.some((p) => p.key === r.pattern) &&
        !studies.some((p) => "study-" + p.slug === r.pattern) &&
        !patterns.some((p) => ref(p) === r.pattern)
          ? option(
              r.pattern,
              selectedPattern?.name || "Saved pattern",
              r.pattern,
            )
          : "";
      pane.innerHTML = `<section data-inspector-section="form"><h3>Form ${doc.form === "poker-chip" ? '<button class="text-action" id="design-face">Center face</button>' : `<span>${esc(obj.name)}</span>`}</h3><div class="design-pair">
        ${num("form-width", "Width · mm", doc.width, 5, 150, 0.01)}${num("form-height", "Height · mm", doc.height, Math.min(5, obj.height), 150, 0.01)}
        ${obj.group === "Games / Chess" ? num("form-waist", "Waist · %", doc.waist ?? 100, 65, 140, 1) : ""}${num("design-layer", "Print layer · mm", doc.layer, 0.08, 0.32, 0.01)}</div>
        ${doc.form === "fused-monster" ? monsterControls(doc) : ""}
        <button type="button" class="text-action paint-surface" id="paint-surface">Edit face masks</button></section>
        ${stampSummary(doc)}
        ${doc.layout === "parts" ? `<section data-inspector-section="regions"><h3>Parts</h3>${doc.part_names.length > 12
          ? `<select id="design-part" aria-label="Select part">${doc.part_names.map((name, i) => option(i, name, active)).join("")}</select>`
          : `<div class="region-list" aria-label="Select part">${doc.part_names.map((name, i) => {
              const region = doc.regions[i];
              const fill = library.get(doc.pattern_specs[region.pattern]?.palette?.[0])?.color || colorOf(region);
              return `<button class="region-chip" data-region="${i}" aria-pressed="${active === i}" style="--chip:${esc(fill)}"><i></i>${esc(name)}</button>`;
            }).join("")}</div>`}</section>` : `<section data-inspector-section="regions"><h3>Regions<button id="design-repeat" class="text-action">Repeat colors</button></h3><div class="design-pair">
        ${num("form-bands", "Height bands", bands.length, 1, 48)}
        <label>${bands.length > 1 ? "Sectors · all bands" : "Radial sectors"}<input id="form-sectors" type="number" min="1" max="48" step="1" placeholder="Mixed" value="${doc.band_sectors ? "" : doc.sectors}"></label></div>
        ${bands.some((b) => b.count > 1) ? num("form-angle", "Sector rotation · °", doc.rotation, -180, 180, 1) : ""}
        ${bands.length > 1 ? `<div class="design-band-fields design-pair"><label>Height band<select id="design-band">${bands.map((b) => option(b.index, `Band ${b.index + 1} of ${bands.length}`, band)).join("")}</select></label>${num("band-sectors", "Sectors in band", current.count, 1, 48)}</div>` : ""}
        ${current.count > 1 ? `<div class="region-list" aria-label="Select sector">${swatches}</div>` : ""}</section>`}
        <section data-inspector-section="assignment"><h3>${doc.part_names ? esc(doc.part_names[active]) : current.count > 1 ? "Sector " + String(sector + 1).padStart(2, "0") : "Band " + (band + 1)}<span class="region-heading-tools">${current.count > 1 && bands.length > 1 ? "Band " + (band + 1) : ""}<button id="region-actions" type="button" class="text-action" aria-label="Region actions" title="Region actions">•••</button></span></h3>
        ${doc.cuts.length ? `<div class="design-pair design-boundaries">${band > 0 ? num("band-from", "From · mm", doc.cuts[band - 1], doc.layer, doc.height - doc.layer, doc.layer) : "<label>From · mm<output>0</output></label>"}${band < doc.cuts.length ? num("band-to", "To · mm", doc.cuts[band], doc.layer, doc.height - doc.layer, doc.layer) : `<label>To · mm<output>${doc.height}</output></label>`}</div>` : ""}
        <label>Filament<color-select><select id="region-filament" ${r.pattern ? "disabled" : ""}>${option(0, "Unassigned", r.filament)}${filaments.map((f) => option(f.id, [f.name, f.brand, f.material].filter(Boolean).join(" · "), r.filament)).join("")}</select></color-select></label>
        <label>Surface<select id="region-surface">${option("", "Smooth", r.surface)}${finishes.map((p) => option(ref(p), p.name, r.surface)).join("")}${r.surface && !finishes.some(p => ref(p) === r.surface) ? option(r.surface, surf ? surf.name + " · rev " + surf.revision : "Saved finish", r.surface) : ""}</select></label>
        ${editable ? `<div class="design-adjust-row"><small>${r.surface_settings?.pitch ?? surf.pitch} mm spacing</small><button class="text-action" id="adjust-region-surface">Adjust surface</button></div>` : ""}
        <label>Print pattern<select id="region-pattern">${option("", "Solid filament", r.surface_inks ? "finish" : r.pattern)}${editable ? option("finish", "Surface filaments", r.surface_inks ? "finish" : r.pattern) : ""}${oldOption}${checks.length ? `<optgroup label="Layered surfaces">${checks.map((p) => option(p.key, p.spec.name, r.pattern)).join("")}</optgroup>` : ""}${savedOptions ? `<optgroup label="Saved patterns">${savedOptions}</optgroup>` : ""}<optgroup label="Pattern collection">${studies
          .filter((p) => p.inks.length <= filaments.length)
          .map((p) => option("study-" + p.slug, p.name, r.pattern))
          .join("")}</optgroup></select></label>
        ${selectedPattern ? `<div class="design-inks">${selectedPattern.palette.map((k, i) => `<label>Ink ${i + 1}<color-select><select data-ink="${i}">${filaments.map((f) => option(f.id, f.name, k)).join("")}</select></color-select></label>`).join("")}</div>` : ""}
        ${
          current.count > 1 &&
          doc.regions
            .slice(current.start, current.start + current.count)
            .some(
              (other) =>
                other.surface !== r.surface ||
                JSON.stringify(other.surface_settings || {}) !== JSON.stringify(r.surface_settings || {}) ||
                other.pattern !== r.pattern ||
                !!other.surface_inks !== !!r.surface_inks,
            )
            ? '<button type="button" class="text-action band-finish" id="band-finish">Apply this finish to whole band</button>'
            : ""
        }
        </section>`;
      stamps.bind();
      q("#region-actions", pane).onclick = e => {
        const box = e.currentTarget.getBoundingClientRect();
        regionMenu({x:box.left, y:box.bottom + 4});
      };
      if (doc.form === "fused-monster") {
        bindMonsterControls(pane, doc, filaments, next => {
          if (!alive || !pane.isConnected) return;
          change(() => { doc = next; active = 0; focusMode = null; });
        });
      }
      const paintSurface = q("#paint-surface", pane);
      if (paintSurface) paintSurface.onclick = () => paintMasks();
      const face = q("#design-face", pane);
      if (face) face.onclick = () => {
        editingFace = "front";
        setFocus(doc.face_inlays?.front ? (focusMode || "highlight") : null, "face");
        inspector();
        q("#face-filament", pane)?.focus({preventScroll:true});
      };
      function input(id, apply) {
        const e = q("#" + id, pane);
        if (!e) return;
        e.onchange = () => {
          if (!e.checkValidity() || !Number.isFinite(e.valueAsNumber)) {
            e.reportValidity();
            return;
          }
          apply(e.valueAsNumber);
        };
      }
      input("form-waist", (v) => change(() => (doc.waist = v)));
      input("form-width", (v) => change(() => (doc.width = v)));
      input("form-height", (v) => {
        const cuts = doc.cuts.map((z, i) => collections?.linkFor("cut", i)?.value ?? snap((z * v) / doc.height, doc.layer));
        if (!inlaysFit(doc, v, doc.layer)) {
          notice("Reduce the center inlay depth before shortening the chip.");
          inspector();
          return;
        }
        if (!validCuts(cuts, v, doc.layer)) {
          notice("The bands need at least one layer each.");
          inspector();
          return;
        }
        change(() => {
          doc.cuts = cuts;
          doc.height = v;
        });
      });
      input("form-bands", (v) => reshape(v));
      input("form-sectors", (v) => reshape(bands.length, v));
      input("band-sectors", (v) => reshape(bands.length, null, band, v));
      const bandSelect = q("#design-band", pane);
      if (bandSelect)
        bandSelect.onchange = () => {
          const next = bands[+bandSelect.value];
          active = next.start + Math.min(sector, next.count - 1);
          setFocus(focusMode || "highlight", next.count > 1 ? "band" : "region");
          inspector();
          q("#design-band", pane).focus({ preventScroll: true });
        };
      input("form-angle", (v) => change(() => (doc.rotation = v)));
      function setCut(index, value) {
        const cuts = doc.cuts.slice();
        cuts[index] = snap(value, doc.layer);
        if (!validCuts(cuts, doc.height, doc.layer)) {
          notice("Keep boundaries a layer apart and in order.");
          inspector();
          return;
        }
        change(() => (doc.cuts = cuts));
      }
      input("band-from", (v) => setCut(band - 1, v));
      input("band-to", (v) => setCut(band, v));
      input("design-layer", (v) => {
        const cuts = doc.cuts.map(z => snap(z, v));
        if (cuts.some((cut, i) => collections?.linkFor("cut", i) && Math.abs(cut - doc.cuts[i]) > .00001)) {
          notice("Choose a layer height that fits the linked band boundaries.");
          inspector();
          return;
        }
        if (!inlaysFit(doc, doc.height, v)) {
          notice("Reduce the center inlay depth before increasing layer height.");
          inspector();
          return;
        }
        if (!validCuts(cuts, doc.height, v)) {
          notice("This layer height merges adjacent bands.");
          inspector();
          return;
        }
        change(() => {
          doc.layer = v;
          doc.cuts = cuts;
        });
      });
      pane.querySelectorAll("[data-region]").forEach(
        (b) =>
          (b.onclick = () => {
            active = +b.dataset.region;
            setFocus(focusMode || "highlight", "region");
            inspector();
          }),
      );
      q("#region-filament").onchange = (e) =>
        change(() => {
          if (doc.band_repeats?.[band]?.length && !r.surface_inks) {
            const sequences = doc.band_repeats.slice();
            sequences[band] = [];
            writeSequences(doc, sequences);
          }
          r.filament = +e.target.value;
        }, !!r.surface_inks);
      const adjust = q("#adjust-region-surface", pane);
      if (adjust) adjust.onclick = () => {
        editingSurface = true;
        inspector();
        pane.scrollTop = 0;
        q("#design-surface-back", pane).focus({preventScroll:true});
      };
      q("#region-surface").onchange = (e) =>
        change(() => {
          r.surface = e.target.value;
          delete r.surface_settings;
          const finish = finishes.find((p) => ref(p) === r.surface);
          r.surface_inks =
            !r.pattern && !!Object.keys(finish?.bindings || {}).length;
          if (r.surface_inks && library.has(finish.bindings.ground))
            r.filament = finish.bindings.ground;
        });
      q("#region-pattern").onchange = (e) =>
        change(() => {
          r.surface_inks = e.target.value === "finish";
          r.pattern = r.surface_inks ? "" : e.target.value;
          if (r.pattern && !doc.pattern_specs[r.pattern]) {
            const study = studies.find((p) => "study-" + p.slug === r.pattern);
            if (study) {
              const bound = bindStudy(study, filaments, scoreForColor);
              if (bound.palette.some((k) => !k))
                bound.palette = nearest(
                  filaments,
                  study.inks.map((i) => i.color),
                );
              doc.pattern_specs[r.pattern] = bound;
            } else {
              const source =
                checks.find((p) => p.key === r.pattern)?.spec ||
                patterns.find((p) => ref(p) === r.pattern);
              doc.pattern_specs[r.pattern] = structuredClone(source);
            }
          }
        });
      pane.querySelectorAll("[data-ink]").forEach(
        (el) =>
          (el.onchange = () => {
            const index = +el.dataset.ink,
              id = +el.value;
            change(() => {
              if (
                [...doc.regions, ...designMasks(doc).map(m=>m.region)].some(
                  other => other !== r && other.pattern === r.pattern,
                )
              ) {
                const local = "study-local-" + crypto.randomUUID();
                doc.pattern_specs[local] = structuredClone(selectedPattern);
                r.pattern = local;
              }
              const p = doc.pattern_specs[r.pattern] ??= structuredClone(selectedPattern),
                prev = p.palette[index],
                other = p.palette.indexOf(id);
              if (other >= 0) p.palette[other] = prev;
              p.palette[index] = id;
            });
          }),
      );
      const finishBand = q("#band-finish", pane);
      if (finishBand)
        finishBand.onclick = () =>
          change(() => {
            for (const other of doc.regions.slice(
              current.start,
              current.start + current.count,
            )) {
              other.surface = r.surface;
              if (r.surface_settings) other.surface_settings = structuredClone(r.surface_settings);
              else delete other.surface_settings;
              other.pattern = r.pattern;
              other.surface_inks = !!r.surface_inks;
            }
          });
      const repeat = q("#design-repeat", pane);
      if (repeat) repeat.onclick = repeatColors;
      const part = q("#design-part", pane);
      if (part) part.onchange = () => {
        active = Number(part.value);
        setFocus(focusMode || "highlight", "region");
        inspector();
        q("#design-part", pane).focus();
      };
      collections?.bindInspector(pane,active,band);
    }
    function validCuts(cuts, h, layer) {
      const values = [0, ...cuts, h];
      return values.slice(1).every((z, i) => z - values[i] >= layer - 0.00001);
    }
    function repeatColors() {
      editColorRepeat(
        doc,
        active,
        filaments,
        state.palettes,
        (draft) => {
          repeatPreview = draft;
          if (alive) canvas.tint(draft || doc, library);
        },
        (sequences, regions) => {
          const rebuild = doc.regions.some(
            (r, i) =>
              r.pattern !== regions[i].pattern ||
              r.surface_inks !== regions[i].surface_inks,
          );
          change(() => {
            writeSequences(doc, sequences);
            doc.regions = regions;
          }, rebuild);
        },
      );
    }
    const galleryCache = new Map();
    async function saveCurrent(name=doc.name,id=doc.id) {
      const data={...doc, name, stamps:doc.stamps??[],surface_strokes:doc.surface_strokes??[],slice_paint:doc.slice_paint??[]};
      if(doc.layout==="parts")data.part_masks=doc.part_masks??{};
      const saved=await json("design/documents"+(id?"/"+id:""),id?"PUT":"POST",data);
      doc=saved;
      const index=catalog.designs.findIndex(d=>d.id===doc.id);
      if(index<0)catalog.designs.unshift(doc);else catalog.designs[index]=doc;
      undo.length=redo.length=0;dirty=false;
      refresh(false);
      return doc;
    }
    function openCollectionMember(next) {
      if (doc.id === next.id && (dirty || doc.revision === next.revision)) return;
      if (!dirty) { replaceDoc(next); return; }
      modal("Open another design?",`<div class="dialog-body"><p>Save the edits to ${esc(doc.name)} before opening ${esc(next.name)}.</p></div><div class="dialog-foot"><button id="collection-stay" class="secondary">Keep editing</button><button id="collection-save-open" class="primary">Save and open</button></div>`);
      q("#collection-stay").onclick=()=>q("#dialog").close();
      q("#collection-save-open").onclick=async e=>{const button=e.currentTarget;button.disabled=true;try{await saveCurrent();replaceDoc(next);}catch(err){button.disabled=false;notice(err.message);}};
    }
    collections=designCollections({button:q("#design-collection",main),catalog,filaments,surfaces:finishes,readMesh,cache:galleryCache,
      getDoc:()=>doc,isDirty:()=>dirty,save:()=>saveCurrent(),choose:openCollectionMember,updateInspector:inspector,
      reconcile(before,after){
        if(doc.id!==after.id)return;
        if(dirty) {
          doc=mergeCollectionChange(doc,before,after);
          for(const stack of [undo,redo]) for(let i=0;i<stack.length;i++) stack[i]=JSON.stringify(mergeCollectionChange(JSON.parse(stack[i]),before,after));
        } else doc=after;
        refresh();
      },
    });
    function switchTo(next, mesh) {
      closeGallery?.();
      if (dirty) {
        modal(
          "Switch object?",
          '<div class="dialog-body"><p>Your current design has unsaved changes.</p></div><div class="dialog-foot"><button class="secondary" id="switch-cancel">Keep editing</button><button class="primary" id="switch-confirm">Discard and switch</button></div>',
        );
        q("#switch-cancel").onclick = () => q("#dialog").close();
        q("#switch-confirm").onclick = () => replaceDoc(next, mesh);
      } else replaceDoc(next, mesh);
    }
    const chooseObject = obj => switchTo(newObject(obj, filaments));
    q("#object-library").onclick = () => openObjectLibrary(catalog, chooseObject);
    const exploreButton = q("#design-explore");
    json("explore/capabilities").then(() => {
      exploreButton.hidden = false;
      if (workspace.isConnected && history.state?.resumeExploration) exploreButton.click();
    }).catch(() => {});
    exploreButton.onclick = async () => {
      try {
        const { openExplore } = await import("./explore.js");
        closeExplore = openExplore({ doc: structuredClone(doc), state, catalog, readMesh, active,
          openDesign(saved) {
            const idx = catalog.designs.findIndex(item => item.id === saved.id);
            if (idx < 0) catalog.designs.unshift(saved);
            else catalog.designs[idx] = saved;
            switchTo(saved);
          }
        });
      } catch (error) { notice(error.message); }
    };
    workspace.ondragover = e => {
      if (e.dataTransfer.types.includes("Files")) e.preventDefault();
    };
    workspace.ondrop = e => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      importObjectFile(e.dataTransfer.files[0], catalog, chooseObject);
    };
    q("#saved-designs").onclick = () => {
      closeGallery?.();
      closeGallery = openSavedDesigns(catalog, library, readMesh, galleryCache, switchTo);
    };
    q("#design-undo").onclick = () => historyStep(undo, redo);
    q("#design-redo").onclick = () => historyStep(redo, undo);
    q("#design-fit").onclick = () => {
      canvas.reset();
      settings.hidePopover();
      q("#design-model").focus({preventScroll:true});
    };
    q("#design-save").onclick = () => {
      modal(
        "Save design",
        `<form id="object-save-form"><div class="dialog-body"><label class="field">Name<input name="name" maxlength="80" required value="${esc(doc.name)}"></label></div><div class="dialog-foot"><button type="button" class="secondary" data-close>Cancel</button><div class="design-actions">${doc.id ? '<button class="secondary" value="copy">Save a copy</button>' : ""}<button class="primary">Save design</button></div></div></form>`,
      );
      q("[data-close]").onclick = () => q("#dialog").close();
      q("#object-save-form").onsubmit = async (e) => {
        e.preventDefault();
        const name=e.target.elements.name.value.trim(), id=e.submitter?.value==="copy" ? 0 : doc.id;
        e.submitter.disabled=true;
        try {
          await saveCurrent(name,id);
          q("#dialog").close();
          notice("Design saved.");
        } catch (err) {
          notice(err.message);
        } finally {
          e.submitter.disabled = false;
        }
      };
    };
    q("#design-export").onclick = () => {
      const purgePlan = slicing.exportPlan(), sliceEngine = slicing.selectedEngine();
      modal(
        "Export design",
        `<div class="dialog-body"><h3>${esc(doc.name)}</h3><p>${regionSummary()} · ${doc.layer} mm layers</p><div id="design-profile"></div>${purgePlan ? "<p>Includes the Purge Studio settings from this slice.</p>" : ""}<p class="error" role="alert"></p></div>
        <div class="dialog-foot"><button data-close class="secondary">Cancel</button><div class="design-actions"><button id="design-open" class="secondary" hidden>Open in slicer</button><button id="design-download" class="primary" disabled>Download 3MF</button></div></div>`,
      );
      const panel = q("#dialog-content"),
        download = q("#design-download"),
        open = q("#design-open");
      q("[data-close]").onclick = () => q("#dialog").close();
      swatchProfile(q("#design-profile"), state, true, slicing.selectedProfile()).finally(
        () => {
          const select = q("#design-profile select");
          if ((purgePlan || sliceEngine === "orca") && select) select.disabled = true;
          download.disabled = false;
        },
      );
      json("slicer")
        .then((r) => (open.hidden = !r.name))
        .catch(() => {});
      async function exportFile(opening) {
        open.disabled = download.disabled = true;
        const button = opening ? open : download,
          caption = button.textContent;
        button.textContent = "Preparing…";
        try {
          const res = await api(
            "design/" + (opening ? "open" : "export"),
            "POST",
            { ...doc, ...profileRequest(panel, state.preferences), slice_engine: sliceEngine, ...(purgePlan ? {purge_plan: purgePlan} : {}) },
          );
          if (!opening) await saveResponse(res, doc.name + ".3mf");
          if (alive) q("#dialog").close();
        } catch (err) {
          const box = q(".error", panel);
          if (box) box.textContent = err.message;
        } finally {
          open.disabled = download.disabled = false;
          button.textContent = caption;
        }
      }
      download.onclick = () => exportFile(false);
      open.onclick = () => exportFile(true);
    };
    workspaceTools = bindDesignTools(workspace, {
      current: () => doc,
      finishPaint: () => painter?.finish() ?? true,
      resetInspector() {
        paintUse=null;
        freehand.close();stamps.close();
        editingFace = null;
        editingSurface = false;
        inspector();
      },
      paint: tool => tool==="brush" ? openBrush() : paintMasks(undefined, tool),
      stamp: () => stamps.open(),
      stampActive: () => stamps.active,
    });
    const swatchPatterns = new Map(patterns.map(p=>[ref(p),p]));
    for (const check of checks) swatchPatterns.set(check.key,check.spec);
    for (const study of studies) {
      if (study.inks.length > filaments.length) continue;
      const spec=bindStudy(study,filaments,scoreForColor);
      if (spec.palette.includes(null)) spec.palette=nearest(filaments,study.inks.map(i=>i.color));
      swatchPatterns.set("study-"+study.slug,spec);
    }
    const swatchCatalog = {library,profiles:revisions,patterns:swatchPatterns};
    swatchesInUse = designSwatches(workspace, swatchCatalog, {
      apply(kind,from,to,edits) {
        if (painter && !painter.finish()) return false;
        if (stamps.modified) throw Error("Apply or cancel your stamp edit first.");
        if (workspace.hasAttribute("data-slicing")) {
          q("#design-slice",workspace).click();
          if (workspace.hasAttribute("data-slicing")) return false;
        }
        const next=structuredClone(doc);
        const changed = edits ? editSwatchPattern(next,swatchCatalog,from,edits)
          : replaceSwatch(next,swatchCatalog,kind,from,to);
        if (!changed) return false;
        applySequences(next);
        const linked=collections?.incompatibleLink(next);
        if (linked) throw Error("This assignment follows “"+linked+"”. Edit or unlink it in Collections.");
        if (stamps.active) stamps.close();
        change(()=>{doc=next;});
        return true;
      },
      choose(target,kind) {
        if (stamps.modified) { notice("Apply or cancel your stamp edit first."); return; }
        if (!workspaceTools.select("select")) return;
        const inkKey = target.inkIndex;
        if (target.type==="mask") {
          const field = kind==="filament" && inkKey!==undefined ? '[data-mask-ink="'+inkKey+'"]' : "#mask-"+kind;
          paintMasks(target.id,undefined,target.part??null,field);
          return;
        }
        if (target.type==="stamp") {
          stamps.open(target.id);
          q("#stamp-filament",pane)?.focus();
          return;
        }
        if (target.type==="stroke") {
          openBrush(doc.surface_strokes[target.id]);
          q("#freehand-stroke-filament",pane)?.focus();
          return;
        }
        if (target.type==="line") {
          paintUse=target;
          clearFocus();inspector();
          q("#paint-use-filament",pane)?.focus();
          return;
        }
        if (target.type==="face") editingFace=target.id;
        else active=target.id;
        editingSurface=!!target.role;
        inspector();
        setFocus("highlight",editingFace?"face":"region");
        const field = editingFace ? "#face-filament" : target.role ? "#design-ink-"+target.role :
          inkKey!==undefined ? '[data-ink="'+inkKey+'"]' : "#region-"+kind;
        q(field,pane)?.focus();
      }
    });
    workspace.addEventListener("click",e=>{
      if(!e.target.closest(".design-exit,#object-library,#saved-designs,#design-collection,#design-explore,#design-slice"))return;
      if(freehand.active){freehand.close();workspaceTools.indicate("select");inspector();}
      if(painter && !painter.finish()){e.preventDefault();e.stopImmediatePropagation();}
    },true);
    refresh();
  } catch (err) {
    if (alive) message(`<p class="error" role="alert">${esc(err.message)}</p>`);
  }
}
