import { api, esc, header, icon, modal, primary, q } from "./ui.js";
import { designCollections, mergeCollectionChange } from "./design-collections.js";
import { readMesh } from "./design-previews.js";
import { draftIsDirty, readDraft, storeDraft } from "./design-session.js";
import { mountReferenceForms, objectPortrait } from "./object-library.js";
import { mountSavedDesigns } from "./saved-designs.js";

const sections = [
  ["collections", "Collections", "#objects"],
  ["designs", "Saved designs", "#objects/designs"],
  ["forms", "Reference forms", "#objects/forms"],
];
const collectionLink = id => "#objects/collections/" + id;
const count = (n, label) => n + " " + label + (n === 1 ? "" : "s");
const read = async path => (await api(path)).json();

function collectionCards(groups, catalog) {
  const designs = new Map(catalog.designs.map(d => [d.id, d]));
  const forms = new Map([...catalog.objects, ...(catalog.archived_objects || [])].map(o => [o.key, o]));
  return groups.map(group => {
    const portraits = group.members.slice(0, 3).map(id => {
      const form = forms.get(designs.get(id)?.form);
      const image = form && objectPortrait(form);
      return image ? `<img src="${esc(image)}" loading="lazy" alt="">` : icon("design", 32);
    });
    return `<a class="object-collection-card" href="${collectionLink(group.id)}" aria-label="${esc(group.name)}">
      <span class="object-collection-portraits" aria-hidden="true">${portraits.join("") || icon("collection", 32)}</span>
      <strong>${esc(group.name)}</strong><small>${count(group.members.length, "design")} · ${count(group.variables.length, "variable")}</small></a>`;
  }).join("");
}

function createCollection(root) {
  modal("New collection", `<form id="new-design-collection"><div class="dialog-body">
    <label class="field"><span>Collection name</span><input name="name" maxlength="80" required autofocus></label>
    <p role="alert" class="collection-error"></p></div><div class="dialog-foot">
    <button type="button" class="secondary" data-cancel>Cancel</button>
    <button class="primary">Create collection</button></div></form>`);
  const form = q("#new-design-collection");
  const dialog = q("#dialog");
  q("[data-cancel]", form).onclick = () => dialog.close();
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector(".primary");
    if (button.disabled) return;
    button.disabled = true;
    try {
      const result = await api("design/collections", "POST", {
        name: form.elements.name.value.trim(), members: [], variables: [], bindings: [],
      });
      const group = await result.json();
      if (root.isConnected && form.isConnected && dialog.open) {
        dialog.close();
        location.hash = collectionLink(group.id);
      }
    } catch (error) {
      q("[role=alert]", form).textContent = error.message;
      button.disabled = false;
    }
  };
}

export function showObjectHub(state, section, collectionId, open) {
  const main = q("#main");
  const isIndex = section === "collections" && !collectionId;
  main.innerHTML = header("Object library", isIndex ? primary("object-collection-new", "New collection") : "") +
    `<nav class="object-library-tabs" aria-label="Object library sections">${sections.map(([key, name, href]) =>
      `<a href="${href}" ${key === section ? 'aria-current="page"' : ""}>${name}</a>`).join("")}</nav>
    <section class="object-library-page" aria-label="${sections.find(s => s[0] === section)[1]}">
    <p role="status">Loading…</p></section>`;
  const root = q(".object-library-page", main);
  if (isIndex) q("#object-collection-new").onclick = () => createCollection(root);
  let dispose, active = true;
  const choose = selection => { if (active) open(selection); };

  async function load() {
    const [catalog, list, surfaces] = await Promise.all([
      read("design"),
      section === "collections" ? read("design/collections") : null,
      collectionId ? read("surfaces/profiles") : null,
    ]);
    if (!active) return;
    if (section === "forms") {
      dispose = mountReferenceForms(root, catalog, object => choose({object}));
    } else if (section === "designs") {
      const filaments = new Map(state.filaments.map(f => [f.id, f]));
      dispose = mountSavedDesigns(root, catalog, filaments, readMesh, new Map(), (design, mesh) => choose({design, mesh}));
    } else if (isIndex) {
      root.innerHTML = list.collections.length
        ? `<div class="object-collection-grid">${collectionCards(list.collections, catalog)}</div>`
        : '<p>No collections yet. Create a collection to group your saved designs and share variables.</p>';
    } else {
      const collection = list.collections.find(c => c.id === collectionId);
      root.innerHTML = '<a class="object-collections-back" href="#objects">← All collections</a>';
      if (!collection) {
        root.insertAdjacentHTML("beforeend", '<p role="status">This collection is no longer available.</p>');
        return;
      }
      sessionStorage.setItem("lab-design-collection", String(collection.id));
      root.insertAdjacentHTML("beforeend", `<h2>${esc(collection.name)}</h2><div class="object-collection-detail"></div>`);
      const manager = designCollections({
        page: {root: q(".object-collection-detail", root), collection, collections: list.collections},
        catalog, filaments: state.filaments, surfaces: surfaces.filter(s => s.kind !== "layered_check"),
        readMesh, cache: new Map(), getDoc: readDraft, isDirty: draftIsDirty,
        choose: design => choose({design}),
        reconcile(before, after) {
          const local = readDraft();
          if (local?.id !== after.id) return;
          const dirty = draftIsDirty();
          storeDraft(dirty ? mergeCollectionChange(local, before, after) : after, dirty);
        },
      });
      dispose = manager.close;
    }
  }
  load().catch(error => {
    if (active) root.innerHTML = `<p role="alert">${esc(error.message)}</p>`;
  });
  return () => { active = false; dispose?.(); };
}
