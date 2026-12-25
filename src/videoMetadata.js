// Helpers to keep a video's capture date intact on the receiving device.
//
// Photos carry their date/location in EXIF, inside the file bytes, so galleries
// read it back regardless of how the file was saved. Many videos don't have a
// usable embedded date (creation_time left at 0), so galleries fall back to the
// file's modification time, which becomes "now" once the browser saves it.
// We fill the MP4/MOV header dates from the sender's original lastModified.
//
// iPhone Safari re-exports videos picked from Photos, which sets the header
// dates to the time of the pick. The export copies the source's metadata, so
// the real date can survive in Apple's own tag; we move it back to the header,
// the only place Android looks.

// Seconds between 1904-01-01 (QuickTime epoch) and 1970-01-01 (Unix epoch).
const QT_EPOCH_OFFSET = 2082844800;
const CONTAINER_BOXES = new Set(["moov", "trak", "mdia"]);
const TIME_BOXES = new Set(["mvhd", "tkhd", "mdhd"]);
const MAX_MOOV_SIZE = 64 * 1024 * 1024;
// Header dates this much later than Apple's tag are from an export.
const EXPORT_GAP_SECONDS = 60;

export function isIsoBmffVideo(name = "", type = "") {
  return /\.(mp4|m4v|mov|3gp|3g2)$/i.test(name) || /^video\/(mp4|quicktime|3gpp2?|x-m4v)$/i.test(type);
}

function readType(view, offset) {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3)
  );
}

// Locate a top-level box by reading only box headers from the blob.
async function findTopLevelBox(blob, wantedType) {
  let offset = 0;
  while (offset + 8 <= blob.size) {
    const header = new DataView(await blob.slice(offset, offset + 16).arrayBuffer());
    let size = header.getUint32(0);
    const type = readType(header, 4);
    if (size === 1) {
      if (header.byteLength < 16) return null;
      size = Number(header.getBigUint64(8));
    } else if (size === 0) {
      size = blob.size - offset;
    }
    if (size < 8) return null;
    if (type === wantedType) return { offset, size };
    offset += size;
  }
  return null;
}

// Calls visit(type, view, bodyOffset, boxEnd) for every mvhd/tkhd/mdhd box.
function walkTimeBoxes(view, start, end, visit) {
  let offset = start;
  while (offset + 8 <= end) {
    let size = view.getUint32(offset);
    const type = readType(view, offset + 4);
    let headerSize = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(offset + 8));
      headerSize = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerSize || offset + size > end) return;

    const body = offset + headerSize;
    if (CONTAINER_BOXES.has(type)) {
      walkTimeBoxes(view, body, offset + size, visit);
    } else if (TIME_BOXES.has(type)) {
      visit(type, body, offset + size);
    }
    offset += size;
  }
}

// Reads the creation time of a time box; returns QuickTime seconds or null.
function readCreation(view, body, end) {
  const version = view.getUint8(body);
  if (version === 1 && body + 20 <= end) return Number(view.getBigUint64(body + 4));
  if (version === 0 && body + 12 <= end) return view.getUint32(body + 4);
  return null;
}

// Patches mvhd/tkhd/mdhd dates in place. Returns true if anything changed.
// Only dates that are unset (0) are filled in, unless `overwrite` is set.
export function patchMoovDates(buffer, unixSeconds, overwrite = false) {
  const view = new DataView(buffer);
  const qtTime = BigInt(Math.floor(unixSeconds) + QT_EPOCH_OFFSET);
  let changed = false;

  walkTimeBoxes(view, 0, buffer.byteLength, (type, body, end) => {
    const current = readCreation(view, body, end);
    if (current === null || (current !== 0 && !overwrite)) return;
    if (view.getUint8(body) === 1) {
      view.setBigUint64(body + 4, qtTime);
      view.setBigUint64(body + 12, qtTime);
    } else if (qtTime <= 0xffffffffn) {
      view.setUint32(body + 4, Number(qtTime));
      view.setUint32(body + 8, Number(qtTime));
    } else {
      return;
    }
    changed = true;
  });
  return changed;
}

async function readMoov(blob) {
  const moov = await findTopLevelBox(blob, "moov");
  if (!moov || moov.size > MAX_MOOV_SIZE) return null;
  return { moov, buffer: await blob.slice(moov.offset, moov.offset + moov.size).arrayBuffer() };
}

// Reads mvhd's creation time; returns Unix seconds or null if unset.
function readHeaderDate(buffer) {
  const view = new DataView(buffer);
  let seconds = null;
  walkTimeBoxes(view, 0, view.byteLength, (type, body, end) => {
    if (type === "mvhd" && seconds === null) seconds = readCreation(view, body, end);
  });
  return seconds ? seconds - QT_EPOCH_OFFSET : null;
}

// Reads the capture date Apple devices store as text; returns Unix seconds or
// null. The tag names come before the values, and no other value is a full date.
function readAppleDate(buffer) {
  const text = new TextDecoder("latin1").decode(buffer);
  const tag = text.search(/com\.apple\.quicktime\.creationdate|\u00a9day/);
  if (tag === -1) return null;
  const match = text
    .slice(tag)
    .match(/(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?(?:Z|([+-]\d\d):?(\d\d))/);
  if (!match) return null;
  const [, date, hours, minutes] = match;
  const time = Date.parse(date + (hours ? `${hours}:${minutes}` : "Z"));
  return Number.isNaN(time) ? null : time / 1000;
}

// Returns the date an export replaced in the header, or null if it's intact.
function readReplacedDate(buffer) {
  const apple = readAppleDate(buffer);
  const header = readHeaderDate(buffer);
  if (apple === null) return null;
  return header === null || header - apple > EXPORT_GAP_SECONDS ? apple : null;
}

// Returns the video's embedded creation date, or null if absent.
export async function readVideoCreationDate(file) {
  if (!isIsoBmffVideo(file.name, file.type)) return null;
  try {
    const result = await readMoov(file);
    if (!result) return null;
    const seconds = readReplacedDate(result.buffer) ?? readHeaderDate(result.buffer);
    return seconds !== null ? new Date(seconds * 1000) : null;
  } catch {
    return null;
  }
}

// Detects a video that iPhone Safari converted on pick and whose original date
// is gone, so the sender can be told to pick it from the Files app instead.
const RECENT_MS = 10 * 60 * 1000;
export async function looksLikeFreshExport(file, now = Date.now()) {
  if (!isIsoBmffVideo(file.name, file.type)) return false;
  if (now - file.lastModified > RECENT_MS) return false;
  const embedded = await readVideoCreationDate(file);
  return !embedded || now - embedded.getTime() < RECENT_MS;
}

// Returns `{ blob, lastModified }` with the video's header dates repaired: from
// Apple's tag if an export replaced them, or from lastModified if they are
// unset. Never throws; falls back to the input.
export async function restoreVideoDate(blob, { name, type, lastModified }) {
  const original = { blob, lastModified };
  if (!isIsoBmffVideo(name, type)) return original;
  try {
    const result = await readMoov(blob);
    if (!result) return original;
    const { moov, buffer } = result;
    const replaced = readReplacedDate(buffer);
    const date = replaced !== null ? replaced * 1000 : lastModified;
    if (!date || !patchMoovDates(buffer, date / 1000, replaced !== null)) return original;

    const patched = new Blob(
      [blob.slice(0, moov.offset), buffer, blob.slice(moov.offset + moov.size)],
      { type: blob.type }
    );
    return { blob: patched, lastModified: date };
  } catch (err) {
    console.warn("Could not inspect video metadata:", err);
    return original;
  }
}
