import { esc } from "./ui.js";

const modes = { matching: "Copies of the display", custom: "Choose library objects", court: "Chess side · 14 pieces" };
const option = (value, label, current) => `<option value="${esc(value)}"${String(current) === String(value) ? " selected" : ""}>${esc(label)}</option>`;

export function receiverSetup(recipe, catalog) {
  const first = catalog?.objects.find(o => o.key === "pawn") || catalog?.objects[0];
  return {
    mode: recipe.form === "crown-pair" ? "court" : "matching",
    allocation: "balanced",
    rows: first ? [{key: "form/" + first.key, count: 1, tool: ""}] : [],
  };
}

export function setupRequest(setup) {
  if (setup.mode === "matching") return {};
  if (setup.mode === "court") return {receiver_preset: "court", allocation: setup.allocation};
  return {allocation: setup.allocation, receiver_set: setup.rows.map(row => {
    const [kind, id] = row.key.split("/");
    const receiver = kind === "design" ? {design_id: Number(id)} : {form: id};
    receiver.count = row.count;
    if (setup.allocation === "complementary" && row.tool) receiver.preferred_tool = Number(row.tool);
    return receiver;
  })};
}

export function setupIssue(setup) {
  if (setup.mode !== "custom") return "";
  const rows = setup.rows;
  if (!rows.length) return "Add at least one receiver.";
  if (rows.some(row => !row.key || !Number.isInteger(row.count) || row.count < 1 || row.count > 32))
    return "Give each object a quantity from 1 to 32.";
  return rows.reduce((n, row) => n + row.count, 0) > 32 ? "Choose up to 32 receivers per plate." : "";
}

function choices(catalog, selected) {
  const groups = new Map();
  for (const obj of catalog.objects) {
    if (!groups.has(obj.group)) groups.set(obj.group, []);
    groups.get(obj.group).push(option("form/"+obj.key, obj.name, selected));
  }
  if (catalog.designs.length) groups.set("Saved designs", catalog.designs.map(d => option("design/"+d.id, d.name, selected)));
  return [...groups].map(([name, options]) => `<optgroup label="${esc(name)}">${options.join("")}</optgroup>`).join("");
}

export function receiverSetupForm(setup, catalog, channels, disabled) {
  const hasChoice = setup.mode !== "matching", custom = setup.mode === "custom";
  return `<fieldset class="cl-setup" ${disabled ? "disabled" : ""}><legend>Reclaim into</legend>
    <label><span class="sr-only">Receiver geometry</span><select id="cl-geometry">${Object.entries(modes).map(([key,label])=>option(key,label,setup.mode)).join("")}</select></label>
    ${custom ? `<div class="cl-setup-rows">${setup.rows.map((row,i) => `<div class="cl-setup-row">
      <label>Object<select data-object-key="${i}">${choices(catalog,row.key)}</select></label>
      <label>Quantity<input data-object-count="${i}" type="number" min="1" max="32" step="1" required value="${esc(row.count ?? "")}"></label>
      <button type="button" data-remove-object="${i}" aria-label="Remove receiver group ${i+1}">×</button>
      ${setup.allocation === "complementary" ? `<label class="cl-target-tool">Preferred filament<select data-object-tool="${i}">${option("","Automatic",row.tool)}${channels.map(c=>option(c.id,c.name || "Filament "+c.id,row.tool)).join("")}</select></label>` : ""}
    </div>`).join("")}</div><button type="button" class="secondary" data-add-object ${setup.rows.length>=12 || !catalog.objects.length ? "disabled" : ""}>Add another object</button>` : ""}
    ${setup.mode === "court" ? '<p>8 pawns · 2 knights · 2 bishops · 2 rooks</p>' : ""}
    ${hasChoice ? `<label>Transition routing<select id="cl-allocation">${option("balanced","Spread across the set",setup.allocation)}${option("complementary","Coordinate by color direction",setup.allocation)}</select></label>
      <p>${setup.allocation === "balanced" ? "Share each change across the receiving pieces." : "Favor pieces assigned to the outgoing color first, then the incoming color. The blend on the printed surface depends on the filament."}</p>` : ""}
  </fieldset>`;
}

export function receiverLedger(plan, count, finish) {
  const mixed = !!plan.receivers;
  const room = mixed ? plan.receivers.map(r => r.capacity) : Array(count).fill(plan.capacity);
  const last = plan.events.findLastIndex(e => e.volume > 0);
  return plan.events.map((event,index) => {
    const shares = mixed ? event.shares : room.map(available => Math.min(available,event.volume/count));
    const take = shares.reduce((a,b)=>a+b,0);
    for (let i=0; i<count; i++) room[i] = Math.max(0, room[i]-shares[i]);
    const fresh = finish && index === last ? room.reduce((a,b)=>a+b,0) : 0;
    if (fresh) room.fill(0);
    return {...event, shares, take, fresh, left: Math.max(0,event.volume-take)};
  });
}
