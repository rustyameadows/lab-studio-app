import { paintedPose, returnPosePainter } from "./gallery.js";
import { copyModel, modelScale } from "./models.js";

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const easing = "cubic-bezier(0.32, 0.72, 0, 1)";

function visible(rect, top = 0, bottom = innerHeight) {
  return rect?.width > 0 && rect.height > 0 && rect.bottom > top &&
    rect.top < bottom && rect.right > 0 && rect.left < innerWidth;
}

// Both directions project the painted model between the two centers at a uniform scale.
function fly(dialog, bitmap, from, to, duration, fadeIn = false) {
  const panel = dialog.getBoundingClientRect();
  const start = modelScale(from.width, from.height);
  const scale = start / modelScale(bitmap.width, bitmap.height);
  const width = bitmap.width * scale, height = bitmap.height * scale;
  const dx = to.left + to.width / 2 - from.left - from.width / 2;
  const dy = to.top + to.height / 2 - from.top - from.height / 2;
  const zoom = modelScale(to.width, to.height) / start;
  const canvas = document.createElement("canvas");
  canvas.className = "filament-lift";
  canvas.setAttribute("aria-hidden", "true");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  Object.assign(canvas.style, {
    left: from.left - panel.left + (from.width - width) / 2 + "px",
    top: from.top - panel.top + (from.height - height) / 2 + "px",
    width: width + "px", height: height + "px",
  });
  dialog.append(canvas);
  const animation = canvas.animate(
    [
      { transform: "translate(0, 0) scale(1)", opacity: fadeIn ? 0 : 1 },
      { transform: `translate(${dx}px, ${dy}px) scale(${zoom})`, opacity: 1 },
    ],
    { duration, easing, fill: "both" },
  );
  return { canvas, animation };
}

export function filamentMotion(dialog, opening, initialMode, animate) {
  const events = new AbortController();
  const { signal } = events;
  const sheet = dialog.querySelector("#dialog-content");
  const origin = opening?.source;
  let flight, landing, fade, closing;
  let backdropPress = false;
  let poseFrame = 0;

  function settle() {
    cancelAnimationFrame(poseFrame);
    flight?.canvas.remove();
    flight?.animation.cancel();
    flight = null;
    landing?.classList.remove("filament-landing");
    landing = null;
  }

  function enter(target) {
    const from = origin?.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    if (!visible(from) || !visible(to)) return;
    origin.classList.add("filament-origin");
    landing = target;
    landing.classList.add("filament-landing");
    flight = fly(dialog, origin, from, to, 360);
    const { animation } = flight;
    animation.finished.then(() => {
      if (flight?.animation === animation) settle();
    }, () => {});
    return animation;
  }

  async function leave() {
    if (!animate || reducedMotion.matches || document.hidden) {
      dialog.close();
      return;
    }
    const stage = sheet.querySelector("#filament-stage");
    const preview = stage?.firstElementChild;
    const mode = sheet.querySelector("[data-preview][aria-pressed=true]")?.dataset.preview;
    const surface = stage ? sheet : dialog;
    const from = (flight?.canvas || preview)?.getBoundingClientRect();
    const to = origin?.getBoundingClientRect();
    const clip = sheet.getBoundingClientRect();
    const travel = origin?.isConnected && visible(to) &&
      (flight ? visible(from) : visible(from, clip.top, clip.bottom));
    const opacity = getComputedStyle(surface).opacity;
    const transform = getComputedStyle(surface).transform;
    const shade = getComputedStyle(dialog, "::backdrop").opacity;

    let duration = 260;
    if (flight) {
      // Redirect from the exact frame on screen, including a close during the first frame.
      const progress = flight.animation.effect.getComputedTiming().progress ?? 0;
      duration = Math.max(1, Math.round(duration * Math.sqrt(progress)));
    }
    if (travel) {
      const pose = mode === initialMode && paintedPose(preview);
      const bitmap = flight?.canvas || (pose ? preview : origin);
      const returningFromOtherPreview = !flight && !pose;
      const paintPose = bitmap === preview && returnPosePainter(preview, opening.pose);
      settle();
      origin.classList.add("filament-origin");
      if (!returningFromOtherPreview) {
        landing = preview;
        landing.classList.add("filament-landing");
      }
      flight = fly(dialog, bitmap, from, to, duration, returningFromOtherPreview);
      if (paintPose) {
        const { canvas, animation } = flight;
        // Recover the clicked orientation in flight. Match the source pixels for the landing.
        function align() {
          const progress = Math.min(1, (animation.currentTime || 0) / (duration * 0.78));
          if (progress < 1) {
            paintPose(canvas, progress);
            poseFrame = requestAnimationFrame(align);
          } else {
            copyModel(origin, canvas);
          }
        }
        poseFrame = requestAnimationFrame(align);
      }
    } else {
      settle();
      if (origin?.classList.contains("filament-origin")) {
        origin.classList.remove("filament-origin");
        origin.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
      }
    }

    const fadeTime = Math.min(180, duration);
    dialog.style.setProperty("--filament-backdrop-opacity", shade);
    dialog.style.setProperty("--filament-exit-time", fadeTime + "ms");
    dialog.classList.add("filament-returning");
    sheet.inert = true;
    fade = surface.animate(
      [{ opacity, transform }, { opacity: 0, transform: travel ? "none" : "scale(0.96)" }],
      { duration: fadeTime, easing, fill: "both" },
    );
    await Promise.allSettled([fade.finished, flight?.animation.finished]);
    if (!signal.aborted && dialog.open) dialog.close();
  }

  function dismiss() {
    if (!signal.aborted && dialog.open) closing ??= leave();
    return closing;
  }

  function cleanup() {
    events.abort();
    settle();
    fade?.cancel();
    origin?.classList.remove("filament-origin");
    sheet.inert = false;
    dialog.classList.remove("filament-returning");
    dialog.style.removeProperty("--filament-backdrop-opacity");
    dialog.style.removeProperty("--filament-exit-time");
  }

  function interrupt() {
    if (closing) dialog.close();
    else settle();
  }

  dialog.addEventListener("beforetoggle", (e) => {
    if (e.newState === "closed") cleanup();
  }, { signal });
  dialog.addEventListener("close", () => {
    if (!dialog.open) cleanup();
  }, { signal });
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    dialog.close();
  }, { signal });
  dialog.addEventListener("pointerdown", (e) => {
    backdropPress = e.target === dialog && !!sheet.querySelector(".filament-detail");
    if (!closing && !backdropPress && !e.target.closest("#close")) settle();
  }, { capture: true, signal });
  dialog.addEventListener("click", (e) => {
    if (e.target.closest("#close") || (backdropPress && e.target === dialog)) {
      e.preventDefault();
      e.stopPropagation();
      if (e.isTrusted && e.detail === 0) dialog.close();
      else dismiss();
    }
    backdropPress = false;
  }, { capture: true, signal });
  dialog.addEventListener("wheel", () => { if (!closing) settle(); }, { passive: true, signal });
  dialog.addEventListener("keydown", (e) => {
    if (!closing && e.key !== "Escape" && !e.target.closest("#close")) settle();
  }, { signal });
  window.addEventListener("resize", interrupt, { signal });
  document.addEventListener("visibilitychange", () => { if (document.hidden) interrupt(); }, { signal });
  reducedMotion.addEventListener("change", interrupt, { signal });
  return { enter, settle, dismiss };
}
