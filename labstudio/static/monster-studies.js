// Four palette roles per study: skin, belly/highlights, expression and accent.
export const monsterStudies = [
  ["Miso", "dumpling-bear-bright", "#FFD285", "#F6F6F6", "#090909", "#F9C2D5", "feet"],
  ["Fern", "pear-leaf-wink", "#DBEBBA", "#C2E189", "#68724D", "#F9C2D5", "ears"],
  ["Puddle", "dumpling-frills-surprised", "#B3F3FD", "#F6F6F6", "#69398E", "#9D85D1", "ears"],
  ["Plum", "bean-horns-sleepy", "#9D85D1", "#F6F6F6", "#69398E", "#FFD285", "ears feet"],
  ["Marzipan", "mallow-bunny-bright", "#F7D863", "#F6F6F6", "#69398E", "#F9C2D5", ""],
  ["Pepper", "bean-frills-wink", "#DE4343", "#FFD285", "#090909", "#F7D863", "ears"],
  ["Pebble", "mallow-bear-sleepy", "#757575", "#B3F3FD", "#090909", "#F9C2D5", "feet"],
  ["Fig", "pear-bunny-surprised", "#69398E", "#AE96D4", "#090909", "#FFD285", "arms"],
  ["Pickle", "bean-leaf-bright", "#C2E189", "#F6F6F6", "#68724D", "#F7D863", "feet"],
  ["Bubble", "dumpling-bunny-sleepy", "#F7CDD7", "#F6F6F6", "#69398E", "#FFD285", ""],
  ["Ember", "mallow-horns-wink", "#FFD285", "#F6F6F6", "#090909", "#DE4343", "ears feet"],
  ["Dewdrop", "pear-frills-bright", "#A5DAE8", "#F6F6F6", "#68724D", "#DBEBBA", "ears arms"],
  ["Truffle", "dumpling-horns-surprised", "#68724D", "#DBEBBA", "#090909", "#F7D959", "ears"],
  ["Pip", "bean-bear-wink", "#F7D863", "#F6F6F6", "#69398E", "#9D85D1", "feet"],
  ["Thistle", "mallow-leaf-sleepy", "#DBEBBA", "#F6F6F6", "#69398E", "#F9C2D5", "ears"],
];

export function studyColor(study, name, marking = false) {
  const [, , skin, light, dark, accent, accents] = study;
  if (/glint|belly/i.test(name)) return light;
  if (/eye|mouth/i.test(name)) return dark;
  if (marking || /cheek|inner ear/i.test(name)) return accent;
  if ((/foot/i.test(name) && accents.includes("feet")) ||
      (/ear/i.test(name) && accents.includes("ears")) ||
      (/arm/i.test(name) && accents.includes("arms"))) return accent;
  return skin;
}
