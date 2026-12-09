// Use the same actions from the model and the keyboard-accessible Inspector.
export function openRegionMenu(menu, anchor, {heading, scopes = [], mode, scope, inks = [], split, focus, choose, divide, pin, detail}) {
  menu.replaceChildren();
  const title = document.createElement("strong");
  title.textContent = heading;
  menu.append(title);
  function action(parent, label, run) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.onclick = () => { menu.hidePopover(); run(); };
    parent.append(button);
    return button;
  }
  for (const [key, name] of scopes) {
    const row = document.createElement("div");
    row.className = "design-focus-row";
    const label = document.createElement("span");
    label.textContent = name;
    row.append(label);
    for (const [state, verb] of [["highlight", "Highlight"], ["isolate", "Isolate"]]) {
      const button = action(row, verb, () => focus(state, key));
      button.setAttribute("aria-label", verb + " " + name.toLowerCase());
      button.setAttribute("aria-pressed", String(state === mode && key === scope));
    }
    menu.append(row);
  }
  const actions = document.createElement("div");
  actions.className = "design-edit-actions";
  for (const ink of inks) action(actions, ink.label, () => choose(ink));
  if (split) {
    const add = action(actions, "Add height band at " + split.z + " mm", divide);
    add.disabled = !split.allowed;
    if (add.disabled) add.title = split.reason;
  }
  if (detail) action(actions, "Edit detail…", detail);
  if (pin) action(actions, "Pin view", pin);
  menu.append(actions);
  menu.showPopover();
  const margin = 8;
  menu.style.left = Math.max(margin, Math.min(anchor.x, innerWidth - margin - menu.offsetWidth)) + "px";
  menu.style.top = Math.max(margin, Math.min(anchor.y, innerHeight - margin - menu.offsetHeight)) + "px";
  menu.querySelector("button:enabled")?.focus({preventScroll:true});
  menu.onkeydown = e => {
    const buttons = [...menu.querySelectorAll("button:enabled")];
    const i = buttons.indexOf(document.activeElement);
    const step = {ArrowDown:1, ArrowRight:1, ArrowUp:-1, ArrowLeft:-1}[e.key];
    if (!step) return;
    e.preventDefault();
    buttons[(i + step + buttons.length) % buttons.length]?.focus();
  };
}
