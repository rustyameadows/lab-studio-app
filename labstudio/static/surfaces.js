// Original face printing and paper fibers are generated in the app. No external
// image or font requests are needed for a studio to work offline.
const textures = new Map();
const rgb = (hex) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
export function surface(profile, diameter, finish = "") {
  const dim = { ...profile.estimated_mm, ...profile.published_mm };
  const app = profile.appearance;
  return {
    profile,
    flange: rgb(app.tone || "#414044"),
    band: rgb(app.band || "#dedcd0"),
    pitch: ((diameter || profile.diameters_mm[0] || 1.75) * 2) / dim.outer,
    half: dim.width / dim.outer,
    barrel: dim.barrel / dim.outer,
    paper: app.face.endsWith("card"),
    roughness: /silk|gloss|metal/i.test(finish)
      ? 0.19
      : /matte/i.test(finish)
        ? 0.58
        : 0.35,
  };
}
export function faceTexture(profile) {
  if (textures.has(profile.id)) return textures.get(profile.id);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext("2d"),
    app = profile.appearance,
    paper = app.face.endsWith("card");
  ctx.fillStyle = app.tone || "#393a3b";
  ctx.fillRect(0, 0, 512, 512);
  if (paper) {
    if (app.ink) {
      ctx.fillStyle = app.ink === "dark" ? "#35353a" : "#edece7";
      ctx.beginPath();
      ctx.arc(256, 256, 249, 0, Math.PI * 2);
      ctx.fill();
    }
    let seed = 41;
    const rand = () =>
      (seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296;
    for (let i = 0; i < 31000; i++) {
      const x = rand() * 512,
        y = rand() * 512;
      ctx.strokeStyle =
        rand() > 0.51 ? "rgba(255,248,218,.16)" : "rgba(53,33,15,.13)";
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + rand() * 3 + 0.4, y + rand() * 1.4 - 0.7);
      ctx.stroke();
    }
    ctx.fillStyle = app.ink === "dark" ? "#dfded7" : "#403a32";
    ctx.textAlign = "center";
    ctx.font = "bold 35px Arial, sans-serif";
    if (app.face === "overture-card" && !app.label_color) {
      ctx.fillStyle = "#e7b75c";
      ctx.fillRect(7, 7, 498, 498);
      const ink = ctx.createLinearGradient(0, 50, 0, 290);
      ink.addColorStop(0, "#405b9b");
      ink.addColorStop(0.6, "#595a98");
      ink.addColorStop(1, "#cc826c");
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(512, 0);
      ctx.lineTo(512, 306);
      ctx.bezierCurveTo(310, 240, 240, 350, 0, 265);
      ctx.fill();
      ctx.fillStyle = "#f6f1e6";
    }
    if (app.label_color) {
      if (app.multicolor) {
        const label = ctx.createLinearGradient(85, 70, 422, 95);
        ["#78599a", "#3684a0", "#dfb458", "#d06f64"].forEach((v, i) =>
          label.addColorStop(i / 3, v),
        );
        ctx.fillStyle = label;
      } else ctx.fillStyle = app.label_color;
      ctx.beginPath();
      ctx.arc(256, 256, 238, -2.35, -0.79);
      ctx.arc(256, 256, 116, -0.79, -2.35, true);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#faf7ef";
    }
    if (app.face === "panchroma-card" && !app.ink) {
      const ink = ctx.createConicGradient(0, 256, 256);
      [
        "#f19678",
        "#f0d879",
        "#68ba8f",
        "#40adbd",
        "#867fb8",
        "#d785ab",
        "#f19678",
      ].forEach((color, i) => ink.addColorStop(i / 6, color));
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(256, 256, 248, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fff";
    }
    ctx.fillText(
      app.brand_mark ||
        (app.face === "panchroma-card" ? "Panchroma" : profile.maker),
      256,
      133,
    );
    ctx.font = "12px Arial, sans-serif";
    ctx.fillText("3D PRINTING FILAMENT", 257, 154);
    if (app.face === "elegoo-card") {
      ctx.save();
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = 2.5;
      for (const [x, y, rad] of [
        [419, 335, 105],
        [496, 460, 138],
        [433, 525, 93],
      ]) {
        ctx.beginPath();
        ctx.arc(x, y, rad, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    if (app.face === "poly-card") {
      // The PolyFlex/PolyLite kraft face has a dark stepped gauge down the
      // left side and a printed sweep just inside the lower rim.
      ctx.fillStyle = "#393837";
      ctx.beginPath();
      ctx.moveTo(65, 206);
      ctx.lineTo(121, 198);
      ctx.lineTo(115, 244);
      ctx.lineTo(124, 263);
      ctx.lineTo(119, 283);
      ctx.lineTo(131, 326);
      ctx.lineTo(151, 365);
      ctx.lineTo(91, 385);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#c0ab8b";
      ctx.lineWidth = 2;
      for (let tick = 0; tick < 12; tick++) {
        const y = 218 + 12 * tick;
        ctx.beginPath();
        ctx.moveTo(84, y);
        ctx.lineTo(tick % 3 === 0 ? 107 : 96, y - 3);
        ctx.stroke();
      }
      ctx.strokeStyle = "#3b3937";
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(50, 397);
      ctx.bezierCurveTo(183, 437, 358, 458, 463, 361);
      ctx.stroke();
    }
    ctx.save();
    ctx.translate(334, 365);
    ctx.rotate(-0.15);
    ctx.fillStyle = "#e6dfcf";
    if (app.face !== "poly-card") ctx.fillRect(-65, -23, 130, 46);
    ctx.fillStyle = "#363532";
    ctx.font = "bold 11px Arial";
    ctx.fillText(app.print_name || "FILAMENT", 0, -3);
    ctx.font = "10px Arial";
    if (profile.net_g)
      ctx.fillText(
        profile.net_g === 1000
          ? "NET WT   1 kg"
          : "NET WT   " + profile.net_g + " g",
        0,
        13,
      );
    ctx.restore();
    ctx.strokeStyle = "#514737";
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 13; i++) {
      const a = 2.97 + i * 0.032;
      ctx.beginPath();
      ctx.moveTo(256 + 203 * Math.cos(a), 256 + 203 * Math.sin(a));
      ctx.lineTo(
        256 + (i % 3 === 0 ? 188 : 195) * Math.cos(a),
        256 + (i % 3 === 0 ? 188 : 195) * Math.sin(a),
      );
      ctx.stroke();
    }
  }
  if (app.face === "ele-reuse") {
    ctx.strokeStyle = "#c8c8c5";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(63, 304);
    ctx.lineTo(183, 83);
    ctx.lineTo(327, 83);
    ctx.lineTo(453, 304);
    ctx.stroke();
    ctx.fillStyle = "#bdbdbb";
    ctx.font = "bold 19px Arial";
    ctx.textAlign = "center";
    ctx.fillText("ELEGOO", 256, 120);
  }
  if (["ribbed", "clear-disc"].includes(app.face)) {
    ctx.strokeStyle = app.transparent ? "#b6b7bd" : "#45454a";
    ctx.lineWidth = 4;
    for (const radius of [118, 155, 238]) {
      ctx.beginPath();
      ctx.arc(256, 256, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
    const ribs = app.face === "ribbed" ? 20 : 8;
    for (let i = 0; i < ribs; i++) {
      const a = (i * 2 * Math.PI) / ribs;
      ctx.beginPath();
      ctx.moveTo(256 + 95 * Math.cos(a), 256 + 95 * Math.sin(a));
      ctx.lineTo(256 + 239 * Math.cos(a), 256 + 239 * Math.sin(a));
      ctx.stroke();
    }
  }
  if (app.face === "hex-windows" || app.face === "radial-windows") {
    ctx.fillStyle = "#e8e8e7";
    ctx.font = "bold 15px Arial";
    ctx.textAlign = "center";
    ctx.fillText(profile.maker, 118, 255);
    ctx.font = "9px Arial";
    ctx.fillText("3D FILAMENT", 118, 270);
  }
  if (app.full_label) {
    ctx.fillStyle = "#333438";
    ctx.beginPath();
    ctx.arc(256, 256, 224, 0, 2 * Math.PI);
    ctx.arc(256, 256, 94, 0, 2 * Math.PI, true);
    ctx.fill();
    ctx.fillStyle = "#f3f1eb";
    ctx.textAlign = "center";
    ctx.font = "bold 32px Arial";
    ctx.fillText(profile.maker, 257, 119);
    ctx.font = "12px Arial";
    ctx.fillText("3D PRINTING FILAMENT", 257, 142);
  }
  if (app.tag) {
    ctx.strokeStyle = "#e6e4dd";
    ctx.lineWidth = 23;
    ctx.beginPath();
    ctx.arc(256, 256, 89, 0, Math.PI * 2);
    ctx.stroke();
    ctx.save();
    ctx.translate(256, 256);
    ctx.fillStyle = "#181819";
    ctx.font = "bold 11px Arial";
    ctx.textAlign = "center";
    const word = "PRUSAMENT";
    for (let i = 0; i < word.length; i++) {
      ctx.save();
      ctx.rotate((i - 4) * 0.105);
      ctx.fillText(word[i], 0, -86);
      ctx.restore();
    }
    ctx.restore();
  }
  textures.set(profile.id, canvas);
  return canvas;
}
