import { api, esc, modal, notice, q } from "./ui.js";

const selectionKey = "lab-object-library-source";
const core = "rustyameadows/lab-studio-object-library";
const sourceName = (source) =>
  source.repo === core ? "LAB starter library" : source.repo;
const read = async (path, method, data) =>
  (await api(path, method, data)).json();

export function objectPortrait(o) {
  return o.portrait
    ? "/api/v1/design/objects/" + o.key + "/portrait"
    : /^(?!repo-|import-)[a-z-]+$/.test(o.key)
      ? "/design-" + (o.key === "fused-monster" ? "pocket-monster" : o.key) + ".png"
      : "";
}

function card(o, index) {
  const image = objectPortrait(o);
  return `<button data-object="${esc(o.key)}" data-index="${index}">${image ? `<img loading="lazy" src="${esc(image)}" alt="">` : ""}<b>${esc(o.name)}</b><small>${o.height} mm</small></button>`;
}

export function openObjectLibrary(catalog, chooseObject) {
  const dialog = q("#dialog");
  const dispose = referenceForms(q("#dialog-content"), catalog, chooseObject, dialog);
  dialog.addEventListener("close", dispose, { once: true });
  return dispose;
}

export function mountReferenceForms(root, catalog, chooseObject) {
  return referenceForms(root, catalog, chooseObject);
}

function referenceForms(root, catalog, chooseObject, dialog) {
  let active = true;
  let firstElement;
  function show(title, content) {
    if (dialog) modal(title, content);
    else {
      root.innerHTML = (title === "Reference forms" ? "" : `<h2>${esc(title)}</h2>`) + content;
      firstElement = root.firstElementChild;
      root.querySelector("[autofocus]")?.focus();
    }
  }
  const find = (selector) => root.querySelector(selector);
  const isCurrent = (element) => active && root.contains(element) && root.isConnected && (!dialog || dialog.open);
  let selected = sessionStorage.getItem(selectionKey) || "";
  function browse() {
    const source = catalog.sources.find((s) => s.repo === selected);
    selected = source?.repo || "";
    sessionStorage.setItem(selectionKey, selected);
    const objects = catalog.objects.filter((o) =>
      source ? o.source === source.id : !o.source,
    );
    const groups = new Map();
    objects.forEach((o, index) => {
      if (!groups.has(o.group)) groups.set(o.group, []);
      groups.get(o.group).push(card(o, index));
    });
    const sourceActions = source
      ? `<button class="text-action" id="object-disconnect">Disconnect</button><p role="status" class="object-source-status" hidden></p><button class="secondary" id="object-refresh">${source.revision ? "Refresh" : "Load library"}</button>`
      : '<label class="file-btn">Import STL or 3MF<input id="object-import" type="file" accept=".stl,.3mf" hidden></label>';
    show(
      "Reference forms",
      `<div class="dialog-body object-browser">
      <div class="object-library-bar"><select aria-label="Object library source" id="object-source"><option value="">This studio</option>${catalog.sources
        .map(
          (s) =>
            `<option value="${esc(s.repo)}" ${s.repo === selected ? "selected" : ""}>${esc(sourceName(s))}</option>`,
        )
        .join("")}</select>
        <button class="secondary" id="object-connect">Connect library</button>${dialog ? "" : sourceActions}</div>
      ${[...groups].map(([group, cards]) => `<h3>${esc(group)}</h3><div class="object-grid">${cards.join("")}</div>`).join("")}
      ${source && !objects.length ? `<p>${source.revision ? "This repository currently has no model files." : "Load the starter objects from GitHub."}</p>` : ""}
      </div>
      ${dialog ? `<div class="dialog-foot object-library-foot">${sourceActions}</div>` : ""}`,
    );
    find("#object-source").onchange = (e) => {
      selected = e.target.value;
      browse();
    };
    find("#object-connect").onclick = connect;
    find(".object-browser").onclick = (e) => {
      const button = e.target.closest("[data-object]");
      if (button) chooseObject(objects[Number(button.dataset.index)]);
    };
    if (source) {
      find("#object-refresh").onclick = () =>
        update(
          "design/sources/" + source.id + "/refresh",
          "POST",
          undefined,
          selected,
        );
      find("#object-disconnect").onclick = () => {
        show(
          "Disconnect library?",
          `<div class="dialog-body"><p>Remove ${esc(sourceName(source))} from this studio? Your saved designs keep their models.</p>
          <p role="status" class="object-source-status" hidden></p></div><div class="dialog-foot">
          <button class="secondary" id="object-cancel">Cancel</button><button class="primary" id="object-remove">Disconnect</button></div>`,
        );
        find("#object-cancel").onclick = browse;
        find("#object-remove").onclick = () =>
          update("design/sources/" + source.id, "DELETE", undefined, "");
      };
    } else {
      const body = find(".object-browser");
      const importFile = file => importObjectFile(file, catalog, object => {
        if (isCurrent(body)) chooseObject(object);
      });
      find("#object-import").onchange = e => importFile(e.target.files[0]);
      body.ondragover = e => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); };
      body.ondrop = e => {
        e.preventDefault();
        importFile(e.dataTransfer.files[0]);
      };
    }
  }

  function connect() {
    show(
      "Connect object library",
      `<form id="connect-object-form"><div class="dialog-body">
      <label class="field"><span>Public GitHub repository</span><input name="repository" required autofocus placeholder="owner/repository" spellcheck="false" autocapitalize="none"></label>
      <p class="hint">STL and 3MF files on the default branch become objects. Folders become groups.</p>
      <p role="status" class="object-source-status" hidden></p></div><div class="dialog-foot">
      <button type="button" class="secondary" id="object-cancel">Back</button><button class="primary">Connect</button></div></form>`,
    );
    find("#object-cancel").onclick = browse;
    find("#connect-object-form").onsubmit = (e) => {
      e.preventDefault();
      update("design/sources", "POST", {
        repository: e.currentTarget.elements.repository.value,
      });
    };
  }

  async function update(path, method, body, target) {
    const status = find(".object-source-status");
    const controls = [
      ...root.querySelectorAll("button:not(#close), select, input"),
    ];
    controls.forEach((el) => {
      el.disabled = true;
    });
    status.hidden = false;
    status.textContent =
      method === "DELETE" ? "Disconnecting…" : "Checking GitHub…";
    try {
      const result = await read(path, method, body);
      Object.assign(catalog, await read("design"));
      if (!isCurrent(status)) return;
      selected =
        target ?? catalog.sources.find((s) => s.id === result.id)?.repo;
      browse();
      if (result.changed === false) notice("Library is up to date.");
    } catch (err) {
      if (!isCurrent(status)) return;
      status.textContent = err.message;
      controls.forEach((el) => {
        el.disabled = false;
      });
    }
  }
  browse();
  return () => {
    active = false;
    if (!dialog && root.firstElementChild === firstElement) root.replaceChildren();
  };
}

export async function importObjectFile(file, catalog, choose) {
  if (!file) return;
  if (!/\.(stl|3mf)$/i.test(file.name) || file.size > 8 * 1024 * 1024)
    return notice("Choose an STL or 3MF up to 8 MiB.");
  try {
    const encoded = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.onerror = () => reject(Error("Could not read this model."));
      reader.readAsDataURL(file);
    });
    const obj = await read("design/objects", "POST", {
      name:file.name.replace(/\.(stl|3mf)$/i, "").slice(0, 80), model_base64:encoded,
    });
    const index = catalog.objects.findIndex(o => o.key === obj.key);
    if (index < 0) catalog.objects.push(obj);
    else catalog.objects[index] = obj;
    choose(obj);
  } catch (error) {
    notice(error.message);
  }
}
