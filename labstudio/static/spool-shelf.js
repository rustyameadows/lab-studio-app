import { profileFor } from "./catalog-data.js";
import { drawModel } from "./models.js";
import { cachedReelMesh } from "./reels.js";
import { surface } from "./surfaces.js";
import { esc, idLabel } from "./ui.js";

const rest = { yaw: -1.28, pitch: -0.035 };
const presented = { yaw: -0.55, pitch: -0.12 };
const turnTime = 250;
const tau = 2 * Math.PI;
const arc = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

export function mountSpoolShelf(root, rows, open, describe) {
  root.innerHTML = `<div class="spool-shelf">
    <span id="shelf-controls" class="sr-only">Drag or use arrow keys to rotate. Home resets the angle. Activate to view filament details.</span>
    <div class="shelf-reels" role="group" aria-label="Spool shelf"></div></div>`;
  const stage = root.querySelector(".shelf-reels");
  stage.innerHTML = rows
    .map((row) => {
      const detail = describe(row);
      return `<button type="button" class="shelf-reel" data-open="${row.id}" aria-label="${esc([row.name, detail, idLabel(row.id)].filter(Boolean).join(", "))}" aria-describedby="shelf-controls">
      <canvas aria-hidden="true"></canvas>
      <span class="shelf-caption" aria-hidden="true"><strong>${esc(row.name)}</strong><small>${esc(detail)}</small></span>
    </button>`;
    })
    .join("");
  const items = [...stage.children].map((button, index) => {
    const row = rows[index],
      profile = profileFor(row.profile_id);
    return {
      row,
      button,
      index,
      canvas: button.querySelector("canvas"),
      surface: surface(profile, row.diameter_mm, row.finish),
      mesh: null,
      ...rest,
      turn: null,
      dirty: true,
      painted: 0,
    };
  });
  const byButton = new Map(items.map((item) => [item.button, item]));
  const hit = (target) => byButton.get(target.closest(".shelf-reel"));
  const visible = new Set();
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const hover = matchMedia("(any-hover: hover)");
  const events = new AbortController();
  const listen = (target, name, fn) =>
    target.addEventListener(name, fn, { signal: events.signal });

  let frame = 0,
    columns = 1,
    spread = 0,
    active = null,
    interaction = "";
  let drag = null,
    dragged = false,
    pointerType = "",
    orbiting = false;
  let inspecting = false;

  function queuePaint() {
    if (!inspecting && !frame && visible.size && !document.hidden)
      frame = requestAnimationFrame(paint);
  }
  function paint(now) {
    frame = 0;
    for (const item of visible) {
      const spin =
        item === active &&
        interaction === "hover" &&
        !drag &&
        !orbiting &&
        !reduce.matches;
      if (!item.dirty && !item.turn && !spin) continue;
      if (!item.dirty && now - item.painted < 1000 / 30) {
        queuePaint();
        continue;
      }
      if (item.turn) {
        const { start, pose, yawArc, pitchArc } = item.turn;
        const t = Math.max(0, Math.min(1, (now - start) / turnTime));
        // Start turning while the neighbors slide away, then settle into the gap.
        const remaining = 1 - t * t * (3 - 2 * t);
        item.yaw = pose.yaw - yawArc * remaining;
        item.pitch = pose.pitch - pitchArc * remaining;
        if (t === 1) item.turn = null;
      } else if (spin) {
        item.yaw += (Math.min(100, now - item.painted) * tau) / 24000;
      }
      item.painted = now;
      item.dirty = false;
      item.mesh ??= cachedReelMesh(
        item.surface.profile,
        item.row.diameter_mm,
        item.row.grams,
      );
      drawModel(
        item.canvas,
        item.mesh,
        item.row.color,
        item.yaw,
        item.pitch,
        item.surface,
      );
      if (item.turn || spin) queuePaint();
    }
  }
  function turn(item, pose, animate) {
    item.turn = animate
      ? {
          pose,
          start: performance.now(),
          yawArc: arc(item.yaw, pose.yaw),
          pitchArc: arc(item.pitch, pose.pitch),
        }
      : null;
    if (!animate) Object.assign(item, pose);
    item.dirty = true;
  }
  function position(item) {
    const column = item.index % columns;
    const sameRow =
      active &&
      Math.floor(item.index / columns) === Math.floor(active.index / columns);
    const offset = sameRow ? Math.sign(item.index - active.index) * spread : 0;
    item.button.style.zIndex = item === active ? columns + 1 : columns - column;
    item.button.style.transform = `translateX(${offset}px)`;
  }
  function positionRow(item) {
    if (!item) return;
    const first = item.index - (item.index % columns);
    items.slice(first, first + columns).forEach(position);
  }
  function reveal(item, via) {
    if (inspecting || (active === item && interaction === via)) return;
    const old = active;
    const animate = !reduce.matches && (via || interaction) === "hover";
    stage.classList.toggle("shelf-motion", animate);
    if (old) {
      old.button.classList.remove("is-active");
      if (old !== item) turn(old, rest, animate);
    }
    active = item;
    interaction = via;
    orbiting = false;
    if (item) {
      item.button.classList.add("is-active");
      turn(item, presented, animate);
    }
    positionRow(old);
    positionRow(item);
    queuePaint();
  }
  function inspect(item, pointer) {
    if (inspecting) return;
    inspecting = true;
    cancelAnimationFrame(frame);
    frame = 0;
    const transitions = stage.getAnimations({ subtree: true });
    transitions.forEach((animation) => animation.pause());
    item.turn = null;
    const dialog = document.querySelector("#dialog");
    function release() {
      dialog.removeEventListener("beforetoggle", onToggle);
      dialog.removeEventListener("close", onClose);
      inspecting = false;
      transitions.forEach((animation) => animation.play());
      if (interaction === "hover" && !item.button.matches(":hover"))
        reveal(null, "");
      else queuePaint();
    }
    function onToggle(event) {
      if (event.newState === "closed") release();
    }
    function onClose() {
      if (!dialog.open) release();
    }
    listen(dialog, "beforetoggle", onToggle);
    listen(dialog, "close", onClose);
    open(
      item.row,
      {
        pose: [item.yaw, item.pitch],
        source: item.painted ? item.canvas : null,
        land(pose) {
          [item.yaw, item.pitch] = pose;
          item.dirty = true;
        },
      },
      pointer,
    );
  }

  function layout() {
    const width = stage.clientWidth,
      height = items[0].button.offsetHeight;
    if (!width || !height) return;
    const step = height * 0.31;
    // Reserve turning room and keep an outer margin at both ends of every row.
    const openWidth = Math.min(width, height * 1.34);
    spread = (openWidth - step) / 2;
    const fit = 1 + Math.floor((width - openWidth - height * 0.27) / step);
    columns = Math.min(items.length, 12, Math.max(1, fit));
    stage.style.setProperty("--slot-width", step + "px");
    stage.style.setProperty("--open-width", openWidth + "px");
    stage.style.setProperty("--columns", columns);
    for (const item of items) {
      position(item);
      item.dirty = true;
    }
    queuePaint();
  }
  const resize = new ResizeObserver(layout);
  resize.observe(stage);
  layout();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const item = byButton.get(entry.target);
        if (entry.isIntersecting) {
          visible.add(item);
          item.dirty = true;
        } else {
          visible.delete(item);
          item.mesh = null;
          if (active === item && !drag) reveal(null, "");
        }
      }
      queuePaint();
    },
    { rootMargin: "60px" },
  );
  for (const item of items) observer.observe(item.button);

  listen(stage, "pointerdown", (event) => {
    const item = hit(event.target);
    if (!item || !event.isPrimary || event.button !== 0) return;
    pointerType = event.pointerType;
    dragged = false;
    // An untouched reel still allows normal vertical scrolling on a phone.
    const preview = pointerType === "touch" && active !== item;
    if (!preview && active !== item) reveal(item, "hover");
    drag = {
      id: event.pointerId,
      item,
      preview,
      x: event.clientX,
      y: event.clientY,
    };
    if (!preview) item.button.setPointerCapture(event.pointerId);
  });
  listen(stage, "pointermove", (event) => {
    if (drag && event.pointerId === drag.id) {
      const dx = event.clientX - drag.x,
        dy = event.clientY - drag.y;
      if (!dragged && Math.hypot(dx, dy) < 4) return;
      dragged = true;
      if (drag.preview) {
        if (Math.abs(dy) > Math.abs(dx)) return;
        const { yaw, pitch } = drag.item;
        reveal(drag.item, "touch");
        Object.assign(drag.item, { yaw, pitch });
        drag.preview = false;
      }
      orbiting = true;
      const item = drag.item;
      item.turn = null;
      item.yaw += dx * 0.013;
      item.pitch += dy * 0.013;
      item.dirty = true;
      drag.x = event.clientX;
      drag.y = event.clientY;
      queuePaint();
      return;
    }
    if (event.pointerType === "touch" || event.buttons || !hover.matches)
      return;
    const item = hit(event.target);
    if (item) reveal(item, "hover");
    else if (interaction === "hover") reveal(null, "");
  });
  listen(stage, "pointerup", (event) => {
    if (
      event.pointerType !== "touch" ||
      drag?.id !== event.pointerId ||
      dragged
    )
      return;
    inspect(drag.item, true);
  });
  listen(stage, "lostpointercapture", (event) => {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    if (interaction === "hover" && !stage.matches(":hover")) reveal(null, "");
    queuePaint();
  });
  listen(stage, "pointerleave", () => {
    if (!drag && interaction === "hover") reveal(null, "");
  });
  listen(document, "pointerdown", (event) => {
    if (active && !stage.contains(event.target)) reveal(null, "");
  });
  listen(stage, "click", (event) => {
    const item = hit(event.target);
    if (!item || (event.detail && (dragged || pointerType === "touch"))) return;
    inspect(item, event.detail > 0);
  });
  listen(stage, "focusin", (event) => {
    if (event.target.matches(":focus-visible"))
      reveal(hit(event.target), "keyboard");
  });
  listen(stage, "focusout", (event) => {
    if (interaction === "keyboard" && !stage.contains(event.relatedTarget))
      reveal(null, "");
  });
  listen(stage, "keydown", (event) => {
    const item = hit(event.target);
    if (!item) return;
    const angles = {
      ArrowLeft: [-0.16, 0],
      ArrowRight: [0.16, 0],
      ArrowUp: [0, -0.16],
      ArrowDown: [0, 0.16],
    };
    if (event.key === "Escape") {
      reveal(null, "");
      return;
    }
    if (!angles[event.key] && event.key !== "Home") return;
    event.preventDefault();
    reveal(item, "keyboard");
    if (event.key === "Home") turn(item, presented, false);
    else {
      item.yaw += angles[event.key][0];
      item.pitch += angles[event.key][1];
      item.turn = null;
      item.dirty = true;
    }
    queuePaint();
  });
  listen(reduce, "change", () => {
    for (const item of visible)
      if (item.turn) turn(item, item.turn.pose, false);
    queuePaint();
  });
  listen(document, "visibilitychange", () => {
    if (document.hidden) reveal(null, "");
    else queuePaint();
  });
  return () => {
    events.abort();
    resize.disconnect();
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}
