import { api, esc, header, icon, q } from "./ui.js";

export const partTypes = ["Screws & bolts", "Nuts", "Washers", "Threaded inserts", "Standoffs", "Bearings", "Magnets", "Other"];
const sort = new Intl.Collator(undefined, {numeric: true, sensitivity: "base"});

function inventory(rows) {
  if (!rows.length) return '<p class="queue-empty">No matching parts.</p>';
  const groups = new Map();
  for (const row of rows) {
    const key = row.category.toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const sections = [...groups.values()];
  const rank = category => {
    if (category.toLowerCase() === "other") return partTypes.length + 1;
    const index = partTypes.findIndex(t => sort.compare(t, category) === 0);
    return index < 0 ? partTypes.length : index;
  };
  sections.sort(([a], [b]) => rank(a.category) - rank(b.category) || sort.compare(a.category, b.category));
  return '<div class="parts-columns parts-key" aria-hidden="true"><span>Part</span><span>Kit / location</span><span>On hand</span></div>' +
    sections.map(group => {
      group.sort((a,b) => sort.compare(a.name, b.name) || sort.compare(a.specification, b.specification) || sort.compare(a.kit, b.kit));
      return `<section class="part-group"><h2>${esc(group[0].category)}</h2>${group.map(part => {
        const detail = [part.specification ? part.name : "", part.material].filter(Boolean).join(" · ");
        return `<button type="button" class="part-row parts-columns" data-id="${part.id}">
          <span class="part-name"><b>${esc(part.specification || part.name)}</b>${detail ? `<small>${esc(detail)}</small>` : ""}</span>
          <span class="part-source">${part.kit ? `<span>${esc(part.kit)}</span>` : ""}${part.location ? `<small>${esc(part.location)}</small>` : ""}</span>
          <span class="part-count">${part.quantity === null ? "Uncounted" : `${part.quantity}<span class="sr-only"> on hand</span>`}</span>
        </button>`;
      }).join("")}</section>`;
    }).join("");
}

export function showParts(state, openEditor, openLatest) {
  const main = q("#main");
  main.innerHTML = header("Parts library", '<button class="primary" id="new-record">Add part</button>');
  q("#new-record").onclick = () => openEditor("parts");
  if (!state.parts.length) {
    state.partsQuery = "";
    main.insertAdjacentHTML("beforeend", '<p class="queue-empty">No parts yet. Add hardware individually or record each size from a kit.</p>');
    return;
  }
  main.insertAdjacentHTML("beforeend", `<div class="filters"><label class="search">${icon("search",16)}
    <input type="search" aria-label="Search parts" placeholder="Search parts, sizes, or kits…" value="${esc(state.partsQuery)}"></label></div>
    <div id="part-list"></div>`);
  const search = q("input[type=search]", main), list = q("#part-list", main);
  async function filter() {
    const query = search.value.trim();
    state.partsQuery = search.value;
    try {
      const rows = query ? await (await api("parts?q=" + encodeURIComponent(query))).json() : state.parts;
      if (list.isConnected && query === search.value.trim()) list.innerHTML = inventory(rows);
    } catch (error) {
      if (list.isConnected && query === search.value.trim()) list.textContent = error.message;
    }
  }
  search.oninput = filter;
  list.onclick = event => {
    const button = event.target.closest(".part-row");
    if (button) openLatest(button, "parts", row => openEditor("parts", row));
  };
  filter();
}
