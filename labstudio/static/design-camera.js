// Model coordinates are Z-up, with the front of the build plate at negative Y.
const views = new Map([
  ["Front", [0, 0]], ["Rear", [Math.PI, 0]],
  ["Left", [-Math.PI / 2, 0]], ["Right", [Math.PI / 2, 0]],
  ["Top", [0, Math.PI / 2]], ["Bottom", [0, -Math.PI / 2]],
  ["Isometric", [Math.PI / 4, Math.atan(1 / Math.sqrt(2))]],
]);

// Each face's horizontal, downward and outward directions, in signed model axes
// (1 = X, 2 = Y, 3 = Z). The model and the cube share one orthographic camera.
const faces = {
  Front: [1, -3, -2], Rear: [-1, -3, 2], Left: [-2, -3, -1],
  Right: [2, -3, 1], Top: [1, -2, 3], Bottom: [1, 2, -3],
};
const component = (vector, axis) => vector[Math.abs(axis) - 1] * Math.sign(axis);

export function cameraBasis(azimuth, elevation) {
  const ca = Math.cos(azimuth), sa = Math.sin(azimuth);
  const ce = Math.cos(elevation), se = Math.sin(elevation);
  return {right:[ca, sa, 0], up:[-sa*se, ca*se, ce], eye:[sa*ce, -ca*ce, se]};
}

export function cameraControl(root, setView) {
  const names = [...views.keys()];
  root.innerHTML = `<div class="camera-orbit" aria-hidden="true" title="Click a face to snap. Drag horizontally to spin, vertically to tilt, or diagonally to orbit.">
    <div class="camera-cube">${Object.keys(faces)
      .map(name => `<span hidden data-face="${name}">${name}</span>`).join("")}</div></div>
    <select aria-label="Camera view" title="Camera view" disabled>
      <option value="" disabled hidden selected>Free orbit</option>
      ${names.map(name => `<option>${name}</option>`).join("")}</select>`;
  const sides = root.querySelectorAll("[data-face]"), select = root.querySelector("select");
  function snap(name) {
    const angles = views.get(name);
    if (angles && !select.disabled) setView(cameraBasis(...angles), name);
  }
  select.onchange = () => snap(select.value);
  return {
    orbit: root.querySelector(".camera-orbit"),
    snap,
    update({right:r, up:u, eye:e}, name) {
      // Project each visible square directly. Flat transforms also work in
      // WebKitGTK when the window compositor flattens nested CSS 3D layers.
      for (const side of sides) {
        const [across, down, normal] = faces[side.dataset.face];
        side.hidden = component(e, normal) < 1e-6;
        if (side.hidden) continue;
        const x = 50 * component(r, normal), y = -50 * component(u, normal);
        const matrix = [component(r, across), -component(u, across), component(r, down), -component(u, down)];
        side.style.transform = `translate(${x}%, ${y}%) matrix(${matrix.join(",")}, 0, 0)`;
      }
      select.disabled = false;
      select.value = name;
    },
  };
}
