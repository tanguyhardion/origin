// The newest picture (by date taken) this device has transferred, kept in
// localStorage as { name, takenAt }.

export function newerPicture(a, b) {
  if (!a || !b) return a || b || null;
  return b.takenAt > a.takenAt ? b : a;
}

// Accepts stored or received data, which may be missing or malformed.
export function toPicture(value) {
  if (typeof value?.name !== "string" || !Number.isFinite(value.takenAt)) return null;
  return { name: value.name, takenAt: value.takenAt };
}

export function loadLastPicture(key) {
  try {
    return toPicture(JSON.parse(localStorage.getItem(key)));
  } catch {
    return null;
  }
}

// Keeps the newer of the stored and given pictures, and returns it.
export function saveLastPicture(key, picture) {
  const last = newerPicture(loadLastPicture(key), toPicture(picture));
  try {
    if (last) localStorage.setItem(key, JSON.stringify(last));
  } catch (error) {
    console.warn("Could not remember the last picture:", error);
  }
  return last;
}
