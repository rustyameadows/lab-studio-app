// Cumulative deposited length keeps a finely tessellated curve moving at the
// same preview speed as a straight road. Index zero is before the first road.
function pathDistances(paths) {
  const distances = new Float64Array(1 + paths.length / 9);
  for (let i = 0, end = 1; i < paths.length; i += 9, end++) {
    distances[end] =
      distances[end - 1] +
      Math.hypot(paths[i + 3] - paths[i], paths[i + 4] - paths[i + 1], paths[i + 5] - paths[i + 2]);
  }
  return distances;
}

function firstAtLeast(low, high, predicate) {
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (predicate(mid)) high = mid;
    else low = mid + 1;
  }
  return low;
}

export function slicePlayback(workspace, position, seek, showStack) {
  const button = workspace.querySelector("#slice-play");
  const scope = workspace.querySelector("#slice-scope");
  const speed = workspace.querySelector("#slice-speed");
  let animation = 0,
    resume = false,
    indexed,
    distances;

  function pause(keepPosition = true) {
    cancelAnimationFrame(animation);
    animation = 0;
    resume = keepPosition;
    button.setAttribute("aria-label", "Play preview");
    button.textContent = "Play";
  }
  function start() {
    const { study, level, end } = position();
    const { layers } = study.meta;
    const buildup = scope.value === "buildup";
    const oneLayer = scope.value === "layer";
    const from = oneLayer && level ? layers[level - 1].end : 0;
    const to = oneLayer ? layers[level].end : layers.at(-1).end;
    if (oneLayer && from === to) return;
    if (!buildup && indexed !== study.paths) {
      indexed = study.paths;
      distances = pathDistances(indexed);
    }
    if (buildup) showStack();
    const last = buildup ? layers.length : distances[to];
    const first = buildup ? 0 : distances[from];
    const current = buildup ? level + 1 : distances[end];
    let cursor = resume && current < last ? current : first;
    // These are compressed inspection times, independent of printer speed.
    const seconds = buildup ? Math.min(24, layers.length * 0.12) : oneLayer ? 6 : 40;
    const rate = (last - first) / (1000 * seconds);
    let previous = performance.now();
    function draw() {
      if (buildup) {
        const band = Math.max(0, Math.floor(cursor) - 1);
        seek(band, cursor < 1 ? 0 : layers[band].end);
      } else {
        const end = firstAtLeast(from, to, (i) => distances[i] >= cursor);
        const band = oneLayer
          ? level
          : firstAtLeast(0, layers.length - 1, (i) => layers[i].end >= end);
        seek(band, end);
      }
    }
    function tick(now) {
      // The native software renderer coalesces frames. Keep the inspector
      // and toolpath position responsive without rebuilding controls at 120 Hz.
      if (now - previous >= 1000 / 30) {
        cursor = Math.min(last, cursor + (now - previous) * rate * Number(speed.value));
        previous = now;
        draw();
        if (cursor >= last) {
          pause(false);
          return;
        }
      }
      animation = requestAnimationFrame(tick);
    }
    button.textContent = "Pause";
    button.setAttribute("aria-label", "Pause preview");
    draw();
    animation = requestAnimationFrame(tick);
  }

  button.onclick = () => (animation ? pause() : start());
  scope.onchange = () => pause(false);
  const visibility = () => {
    if (document.hidden && animation) pause();
  };
  document.addEventListener("visibilitychange", visibility);
  return {
    pause,
    reset() {
      pause(false);
      indexed = distances = null;
    },
    dispose() {
      pause(false);
      document.removeEventListener("visibilitychange", visibility);
    },
  };
}
