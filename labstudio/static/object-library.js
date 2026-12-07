import { api, esc, modal, notice, q } from "./ui.js";

const selectionKey = "lab-object-library-source";
const core = "rustyameadows/lab-studio-object-library";
const sourceName = (source) =>
  source.repo === core ? "LAB starter library" : source.repo;
const read = async (path, method, data) =>
  (await api(path, method, data)).json();

function card(o, index) {
  const image = o.portrait
    ? "/api/v1/design/objects/" + o.key + "/portrait"
    : /^(?!repo-|import-)[a-z-]+$/.test(o.key)
      ? "/design-" + o.key + ".png"
      : "";
  return `<button data-object="${esc(o.key)}" data-index="${index}">${image ? `<img loading="lazy" src="${esc(image)}" alt="">` : ""}<b>${esc(o.name)}</b><small>${o.height} mm</small></button>`;
}

export function openObjectLibrary(catalog, chooseObject, chooseDesign) {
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
    const saved =
      !source && catalog.designs.length
        ? `<h3>Saved designs</h3><div class="design-saved">${catalog.designs
            .map(
              (d) =>
                `<button class="secondary" data-document="${d.id}">${esc(d.name)}</button>`,
            )
            .join("")}</div>`
        : "";
    modal(
      "Object library",
      `<div class="dialog-body object-browser">
      <div class="object-library-bar"><select aria-label="Object library source" id="object-source"><option value="">This studio</option>${catalog.sources
        .map(
          (s) =>
            `<option value="${esc(s.repo)}" ${s.repo === selected ? "selected" : ""}>${esc(sourceName(s))}</option>`,
        )
        .join("")}</select>
        <button class="secondary" id="object-connect">Connect library</button></div>
      ${saved}${[...groups].map(([group, cards]) => `<h3>${esc(group)}</h3><div class="object-grid">${cards.join("")}</div>`).join("")}
      ${source && !objects.length ? `<p>${source.revision ? "This repository currently has no STL files." : "Load the starter objects from GitHub."}</p>` : ""}
      </div>
      <div class="dialog-foot object-library-foot">${
        source
          ? `<button class="text-action" id="object-disconnect">Disconnect</button><p role="status" class="object-source-status" hidden></p><button class="secondary" id="object-refresh">${source.revision ? "Refresh" : "Load library"}</button>`
          : '<label class="file-btn">Import STL<input id="object-import" type="file" accept=".stl" hidden></label>'
      }</div>`,
    );
    q("#object-source").onchange = (e) => {
      selected = e.target.value;
      browse();
    };
    q("#object-connect").onclick = connect;
    q(".object-browser").onclick = async (e) => {
      const button = e.target.closest("[data-object], [data-document]");
      if (!button) return;
      try {
        if (button.dataset.object)
          chooseObject(objects[Number(button.dataset.index)]);
        else
          chooseDesign(
            await read("design/documents/" + button.dataset.document),
          );
      } catch (err) {
        notice(err.message);
      }
    };
    if (source) {
      q("#object-refresh").onclick = () =>
        update(
          "design/sources/" + source.id + "/refresh",
          "POST",
          undefined,
          selected,
        );
      q("#object-disconnect").onclick = () => {
        modal(
          "Disconnect library?",
          `<div class="dialog-body"><p>Remove ${esc(sourceName(source))} from this studio? Your saved designs keep their models.</p>
          <p role="status" class="object-source-status" hidden></p></div><div class="dialog-foot">
          <button class="secondary" id="object-cancel">Cancel</button><button class="primary" id="object-remove">Disconnect</button></div>`,
        );
        q("#object-cancel").onclick = browse;
        q("#object-remove").onclick = () =>
          update("design/sources/" + source.id, "DELETE", undefined, "");
      };
    } else {
      q("#object-import").onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        if (file.size > 8 * 1024 * 1024)
          return notice("Choose an STL up to 8 MiB.");
        const reader = new FileReader();
        reader.onerror = () => notice("Could not read this STL.");
        reader.onload = async () => {
          try {
            const obj = await read("design/objects", "POST", {
              name: file.name.replace(/\.stl$/i, "").slice(0, 80),
              stl_base64: reader.result.split(",")[1],
            });
            if (!catalog.objects.some((o) => o.key === obj.key))
              catalog.objects.push(obj);
            chooseObject(obj);
          } catch (err) {
            notice(err.message);
          }
        };
        reader.readAsDataURL(file);
      };
    }
  }

  function connect() {
    modal(
      "Connect object library",
      `<form id="connect-object-form"><div class="dialog-body">
      <label class="field"><span>Public GitHub repository</span><input name="repository" required autofocus placeholder="owner/repository" spellcheck="false" autocapitalize="none"></label>
      <p class="hint">STL files on the default branch become objects. Folders become groups.</p>
      <p role="status" class="object-source-status" hidden></p></div><div class="dialog-foot">
      <button type="button" class="secondary" id="object-cancel">Back</button><button class="primary">Connect</button></div></form>`,
    );
    q("#object-cancel").onclick = browse;
    q("#connect-object-form").onsubmit = (e) => {
      e.preventDefault();
      update("design/sources", "POST", {
        repository: e.currentTarget.elements.repository.value,
      });
    };
  }

  async function update(path, method, body, target) {
    const status = q(".object-source-status");
    const controls = [
      ...q("#dialog").querySelectorAll("button:not(#close), select, input"),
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
      if (!status.isConnected || !q("#dialog").open) return;
      selected =
        target ?? catalog.sources.find((s) => s.id === result.id)?.repo;
      browse();
      if (result.changed === false) notice("Library is up to date.");
    } catch (err) {
      status.textContent = err.message;
      controls.forEach((el) => {
        el.disabled = false;
      });
    }
  }
  browse();
}
