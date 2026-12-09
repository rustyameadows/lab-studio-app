import { credentials, refreshSession } from "./assistance-client.js";
const paths = {
  select: '<path d="m5 3 14 9-7 1-3 7z"/>',
  bands: '<path d="M5 5h14v14H5zM5 10h14M5 14h14"/>',
  brush: '<path d="M10 14 19 4a1.5 1.5 0 0 1 2 2L12 16M11 14c-3-2-5 0-5 2s-1 3-3 3c4 2 9 1 9-2z"/>',
  lasso: '<path d="M7 16c-4-1-5-4-4-7 2-5 13-7 17-2 4 6-5 12-12 9-3-2-1-5 2-4 3 1 2 5-1 8"/>',
  fill: '<path d="m4 11 8-8 8 8-8 8zM5 12h14M9 3l5 5M20 15s-2 3-2 4a2 2 0 0 0 4 0c0-1-2-4-2-4z"/>',
  scale: '<path d="M8 3H3v5m0-5 6 6m7 12h5v-5m0 5-6-6M15 4h5v5M4 15v5h5"/>',
  stamp: '<path d="M5 14h14l1 5H4zM8 14c2-2 2-4 1-6a3.3 3.3 0 1 1 6 0c-1 2-1 4 1 6M5 22h14"/>',
  measure: '<path d="m3 15 12-12 6 6L9 21zM12 6l3 3m-6 0 2 2m-5 1 3 3"/>',
  collection: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  account: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  explore: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>',
  design: '<path d="m12 2 8.5 5v10L12 22l-8.5-5V7zM3.5 7l8.5 5 8.5-5M12 12v10"/>',
  surfaces: '<path d="m3 9 9-5 9 5-9 5zM3 14l9 5 9-5M7 7l9 5m-5-7 9 5"/>',
  parts: '<path d="m7 4 10 0 5 8-5 8H7l-5-8z"/><circle cx="12" cy="12" r="3.4"/>',
  palettes:
    '<rect x="3" y="5" width="6" height="14" rx="1"/><path d="m10 6 4-1 4 13-5 1m2-14 4-1 3 11-3 1"/>',
  library: '<path d="M4 5v14m4-14v14m4-15v15m3-14 4 13"/>',
  queue: '<rect x="4" y="3" width="16" height="8" rx="1"/><path d="M4 15h16M4 19h12"/>',
  bench: '<path d="m3 10 9-5 9 5-9 5zM3 14l9 5 9-5"/>',
  devices:
    '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M7 7h10m-5 0v4l-2 2m-3 4h10"/>',
  preferences:
    '<path d="M4 7h6m4 0h6M4 17h10m4 0h2"/><circle cx="12" cy="7" r="2"/><circle cx="16" cy="17" r="2"/>',
  link: '<path d="m9 15 6-6m-5-3 2-2a5 5 0 0 1 7 7l-2 2m-3 5-2 2a5 5 0 0 1-7-7l2-2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
  spool:
    '<ellipse cx="12" cy="12" rx="9" ry="8"/><ellipse cx="12" cy="12" rx="5" ry="4.5"/><circle cx="12" cy="12" r="1"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  camera: '<path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="3"/>',
  regions: '<path d="m12 2 8.5 5v10L12 22l-8.5-5V7zM3.5 7l8.5 5 8.5-5M12 12v10M8 4.5l8.5 5v10M3.5 12l8.5 5 8.5-5"/>',
  undo: '<path d="m8 4-5 5 5 5M3 9h10a7 7 0 0 1 7 7v3"/>',
  redo: '<path d="m16 4 5 5-5 5m5-5H11a7 7 0 0 0-7 7v3"/>',
  sliders:
    '<path d="M3 7h18M3 17h18"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="17" r="2"/>',
  rotate: '<path d="M19 11a7 7 0 1 0-2 6m2-13v7h-7"/>',
  edit: '<path d="m4 16 12-12 4 4L8 20l-5 1zM13 7l4 4"/>',
  savedDesigns: '<path d="M4 5h6l2 2h8v12H4z"/><path d="m9 11 3-1.7 3 1.7v3.5l-3 1.7-3-1.7z"/>',
  shelf: '<path d="M3 19h18M5 6h3v10H5zm6 0h3v10h-3zm6 0 3 1-2 9-3-1z"/>',
};
export const icon = (name, size = 20) =>
  '<svg width="' +
  size +
  '" height="' +
  size +
  '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  paths[name] +
  "</svg>";
export function esc(value = "") {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ],
  );
}
export const q = (selector, root = document) => root.querySelector(selector);
export const idLabel = (id) => "F-" + String(id).padStart(4, "0");
export async function api(path, method = "GET", body) {
  const opts = { method };
  if (body !== undefined) {
    opts.headers = { "Content-Type": "application/json" };
    opts.body = JSON.stringify(body);
  }
  const scoped = /^(assistance|explore)\//.test(path);
  const bearer = scoped && credentials()?.access_token;
  if (bearer) opts.headers = {...opts.headers, Authorization:"Bearer " + bearer};
  let res = await fetch("/api/v1/" + path, opts);
  if (bearer && res.status === 401) {
    const updated = await refreshSession(bearer);
    if (updated) opts.headers.Authorization = "Bearer " + updated.access_token;
    else delete opts.headers.Authorization;
    if (updated || (method === "GET" && path === "assistance/status"))
      res = await fetch("/api/v1/" + path, opts);
  }
  if (!res.ok) {
    let msg = "Request failed (" + res.status + ").";
    try {
      msg = (await res.json()).error || msg;
    } catch {}
    throw new Error(msg);
  }
  return res;
}
let timer;
export function notice(message) {
  const box = q("#feedback");
  box.textContent = message;
  box.classList.add("show");
  clearTimeout(timer);
  timer = setTimeout(() => box.classList.remove("show"), 4500);
}
export function modal(title, html, actions = "") {
  q("#dialog-content").innerHTML =
    '<div class="dialog-head"><h2 id="dialog-title">' +
    esc(title) +
    "</h2>" +
    actions +
    '<button class="icon-btn" id="close" aria-label="Close">' +
    icon("x") +
    "</button></div>" +
    html;
  q("#close").onclick = () => q("#dialog").close();
  const dialog = q("#dialog");
  dialog.scrollTop = 0;
  if (!dialog.open) dialog.showModal();
  else
    (dialog.querySelector("[autofocus]") || q("#close")).focus({
      preventScroll: true,
    });
}
export function header(title, button = "") {
  return (
    '<header class="page-head"><h1>' +
    esc(title) +
    "</h1>" +
    button +
    "</header>"
  );
}
export const primary = (id, label, which = "plus") =>
  '<button class="primary" id="' +
  id +
  '">' +
  icon(which, 17) +
  label +
  "</button>";
