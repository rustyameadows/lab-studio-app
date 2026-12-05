import { api, notice } from "./ui.js";

export async function download(button, kind, options, filename, errorBox) {
  if (button.dataset.downloading) return;
  button.dataset.downloading = "true";
  button.disabled = true;
  if (errorBox) errorBox.textContent = "";
  try {
    const response = await api("exports/" + kind, "POST", options);
    await saveResponse(response, filename, ["swatch", "palette", "stand", "model"].includes(kind));
  } catch (error) {
    if (errorBox) errorBox.textContent = error.message;
    else notice(error.message);
  } finally {
    delete button.dataset.downloading;
    button.disabled = button.dataset.empty === "true";
  }
}

export async function saveResponse(response, filename, useHeader = true) {
    const blob = await response.blob();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = useHeader ? (response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] || filename) : filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
