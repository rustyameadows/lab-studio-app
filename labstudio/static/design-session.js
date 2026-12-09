const key = "lab-object-design-v1";

export function readDraft() {
  try {
    return JSON.parse(sessionStorage.getItem(key));
  } catch {
    return null;
  }
}

export function draftIsDirty() {
  return sessionStorage.getItem(key + "-dirty") === "true";
}

export function storeDraft(doc, dirty) {
  try {
    sessionStorage.setItem(key, JSON.stringify(doc));
    sessionStorage.setItem(key + "-dirty", String(dirty));
  } catch {}
}
