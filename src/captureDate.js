import { isIsoBmffVideo, readVideoCreationDate } from "./videoMetadata.js";

// EXIF sits near the start of both JPEG and HEIC files.
const EXIF_SEARCH_BYTES = 256 * 1024;
const EXIF_IFD_TAG = 0x8769;
const DATE_TAG = 0x9003; // DateTimeOriginal
const OFFSET_TAG = 0x9011; // OffsetTimeOriginal
// A date this close to the pick is probably when the browser made a copy.
const RECENT_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function isPicture({ name, type }) {
  return (
    /^(image|video)\//.test(type) ||
    /\.(jpe?g|png|heic|heif|webp|gif|avif|dng)$/i.test(name) ||
    isIsoBmffVideo(name, type)
  );
}

// Returns { tag: value offset } for one TIFF directory.
function readDirectory(view, start, littleEndian) {
  const entries = {};
  const count = view.getUint16(start, littleEndian);
  for (let i = 0; i < count; i++) {
    const entry = start + 2 + i * 12;
    entries[view.getUint16(entry, littleEndian)] = view.getUint32(entry + 8, littleEndian);
  }
  return entries;
}

function parseExifDate(text, tiff) {
  const view = new DataView(tiff);
  const littleEndian = text.startsWith("II");
  const root = readDirectory(view, view.getUint32(4, littleEndian), littleEndian);
  if (!root[EXIF_IFD_TAG]) return null;
  const exif = readDirectory(view, root[EXIF_IFD_TAG], littleEndian);
  if (!exif[DATE_TAG]) return null;

  const date = text
    .slice(exif[DATE_TAG], exif[DATE_TAG] + 19)
    .match(/^(\d{4}):(\d\d):(\d\d) (\d\d:\d\d:\d\d)$/);
  if (!date) return null;
  const zone = exif[OFFSET_TAG]
    ? text.slice(exif[OFFSET_TAG], exif[OFFSET_TAG] + 6).match(/^[+-]\d\d:\d\d$/)?.[0]
    : "";
  // Without a zone, the date is read in this device's own time zone.
  const time = Date.parse(`${date[1]}-${date[2]}-${date[3]}T${date[4]}${zone ?? ""}`);
  return Number.isNaN(time) ? null : time;
}

async function readExifDate(file) {
  const buffer = await file.slice(0, EXIF_SEARCH_BYTES).arrayBuffer();
  const text = new TextDecoder("latin1").decode(buffer);
  // HEIC also has "Exif" in its item list, so check for the TIFF header after it.
  const match = /Exif\0\0(?=II\*\0|MM\0\*)/.exec(text);
  if (!match) return null;
  const start = match.index + match[0].length;
  return parseExifDate(text.slice(start), buffer.slice(start));
}

// Returns when a photo or video was taken (ms), or null if it isn't one or the
// date can't be trusted. Never throws.
export async function readCaptureDate(file, pickedAt = Date.now()) {
  if (!isPicture(file)) return null;
  try {
    const isVideo = isIsoBmffVideo(file.name, file.type);
    const exifDate = isVideo ? null : await readExifDate(file).catch(() => null);
    if (exifDate !== null && exifDate < pickedAt + DAY_MS) return exifDate;

    const videoDate = isVideo ? await readVideoCreationDate(file) : null;
    const date = videoDate?.getTime() ?? file.lastModified;
    return date > 0 && date < pickedAt - RECENT_MS ? date : null;
  } catch {
    return null;
  }
}
