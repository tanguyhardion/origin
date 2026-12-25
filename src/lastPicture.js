// The newest picture (by date taken) this device has transferred, kept in
// localStorage as { name, takenAt, preview }. The preview is a small JPEG data
// URL, absent when the browser couldn't draw one.

export function newerPicture(a, b) {
  if (!a || !b) return a || b || null;
  return b.takenAt > a.takenAt ? b : a;
}

// Accepts data from the other device, which may be missing or malformed.
export function toPicture(value) {
  if (typeof value?.name !== "string" || !Number.isFinite(value.takenAt)) return null;
  return { name: value.name, takenAt: value.takenAt };
}

function store(key, picture) {
  try {
    localStorage.setItem(key, JSON.stringify(picture));
  } catch (error) {
    console.warn("Could not remember the last picture:", error);
  }
}

export function loadLastPicture(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    const picture = toPicture(value);
    return picture && value.preview ? { ...picture, preview: value.preview } : picture;
  } catch {
    return null;
  }
}

// Keeps the newer of the stored and given pictures, and returns it.
export function saveLastPicture(key, picture) {
  const current = loadLastPicture(key);
  const last = newerPicture(current, toPicture(picture));
  if (last !== current) store(key, last);
  return last;
}

// Adds a preview to `picture`, unless a newer one was saved in the meantime.
export function addPreview(key, picture, preview) {
  const current = loadLastPicture(key);
  if (current && (current.name !== picture.name || current.takenAt !== picture.takenAt)) {
    return current;
  }
  const last = { ...picture, preview };
  store(key, last);
  return last;
}
