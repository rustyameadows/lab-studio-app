// Keep a card's native link or button activation for taps, clicks and Enter.
export function bindCardOrbit(card, canvas, { move, reset, settle }, signal) {
  const options = { signal };
  let pointer = null;
  let rotated = false;
  let touchTap = false;

  card.setAttribute("aria-description", "Drag or use the arrow keys to rotate. Home resets the view.");
  card.addEventListener("pointerdown", e => {
    if (!e.isPrimary || e.button !== 0) return;
    rotated = false;
    touchTap = false;
    if (e.target !== canvas || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, started: e.timeStamp };
    canvas.setPointerCapture(e.pointerId);
  }, options);
  card.addEventListener("dragstart", e => {
    if (pointer) e.preventDefault();
  }, options);
  canvas.addEventListener("pointermove", e => {
    if (e.pointerId !== pointer?.id) return;
    const dx = e.clientX - pointer.x, dy = e.clientY - pointer.y;
    if (!rotated && Math.hypot(dx, dy) < 6) return;
    if (!rotated && e.pointerType === "touch" && Math.abs(dy) > Math.abs(dx)) return;
    rotated = true;
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    move(dx, dy, true);
  }, options);
  const finish = e => {
    if (e.pointerId !== pointer?.id) return;
    touchTap = e.type === "pointerup" && e.pointerType === "touch" && !rotated &&
      e.timeStamp - pointer.started < 500 && Math.hypot(e.clientX-pointer.x,e.clientY-pointer.y) < 6;
    pointer = null;
    if (rotated) settle?.();
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    canvas.addEventListener(type, finish, options);
  }
  if (card instanceof HTMLAnchorElement) {
    // Browsers can suppress the compatibility click immediately after a touch orbit.
    canvas.addEventListener("touchend", e => {
      if (!touchTap || e.touches.length || !e.cancelable) return;
      touchTap = false;
      e.preventDefault();
      card.click();
    }, {signal, passive:false});
  }
  card.addEventListener("click", e => {
    if (!rotated || e.detail === 0) return;
    rotated = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, { capture: true, signal });
  card.addEventListener("keydown", e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    switch (e.key) {
      case "ArrowLeft": move(-14, 0); break;
      case "ArrowRight": move(14, 0); break;
      case "ArrowUp": move(0, -14); break;
      case "ArrowDown": move(0, 14); break;
      case "Home": reset(); break;
      default: return;
    }
    e.preventDefault();
  }, options);
}
