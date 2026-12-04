// Both label and print photos use the same local JPEG size limit.
export function photoCanvas(source) {
  const w = source.videoWidth || source.naturalWidth,
    h = source.videoHeight || source.naturalHeight;
  if (!w || !h) throw new Error("The image is not ready yet.");
  const scale = Math.min(1, 1000 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function fileImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new Error("Could not open this photo. Try a JPEG or PNG.");
  } finally {
    URL.revokeObjectURL(url);
  }
}
