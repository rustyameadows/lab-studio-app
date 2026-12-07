// Model coordinates are Z-up, with the front of the build plate at negative Y.
const views = new Map([
  ["Front", [0, 0]], ["Rear", [Math.PI, 0]],
  ["Left", [-Math.PI / 2, 0]], ["Right", [Math.PI / 2, 0]],
  ["Top", [0, Math.PI / 2]], ["Bottom", [0, -Math.PI / 2]],
  ["Isometric", [Math.PI / 4, Math.atan(1 / Math.sqrt(2))]],
]);

export function cameraBasis(azimuth, elevation) {
  const ca = Math.cos(azimuth), sa = Math.sin(azimuth);
  const ce = Math.cos(elevation), se = Math.sin(elevation);
  return {right:[ca, sa, 0], up:[-sa*se, ca*se, ce], eye:[sa*ce, -ca*ce, se]};
}

export function cameraControl(root, setView) {
  const names = [...views.keys()];
  root.innerHTML = `<div class="camera-orbit" aria-hidden="true" title="Click a face to snap. Drag to orbit.">
    <div class="camera-cube">${names.filter(name => name !== "Isometric")
      .map(name => `<span data-face="${name}">${name}</span>`).join("")}</div></div>
    <select aria-label="Camera view" title="Camera view" disabled>
      <option value="" disabled hidden>Free orbit</option>
      ${names.map(name => `<option>${name}</option>`).join("")}</select>`;
  const cube = root.querySelector(".camera-cube"), select = root.querySelector("select");
  function snap(name) {
    const angles = views.get(name);
    if (angles && !select.disabled) setView(cameraBasis(...angles), name);
  }
  select.onchange = () => snap(select.value);
  return {
    orbit: root.querySelector(".camera-orbit"),
    snap,
    update({right:r, up:u, eye:e}, name) {
      // CSS axes point right, down and toward the viewer. Use the model camera
      // directly so rolled and upside-down views agree with the cube as well.
      cube.style.transform = `matrix3d(${[
        r[0], -u[0], e[0], 0, -r[2], u[2], -e[2], 0,
        -r[1], u[1], -e[1], 0, 0, 0, 0, 1,
      ].join(",")})`;
      select.disabled = false;
      select.value = name;
    },
  };
}
