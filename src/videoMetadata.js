// Helpers to keep a video's capture date intact on the receiving device.
//
// Photos carry their date/location in EXIF, inside the file bytes, so galleries
// read it back regardless of how the file was saved. Many videos don't have a
// usable embedded date (creation_time left at 0), so galleries fall back to the
// file's modification time, which becomes "now" once the browser saves it.
// We fill the MP4/MOV header dates from the sender's original lastModified.

// Seconds between 1904-01-01 (QuickTime epoch) and 1970-01-01 (Unix epoch).
const QT_EPOCH_OFFSET = 2082844800;
const CONTAINER_BOXES = new Set(["moov", "trak", "mdia"]);
const TIME_BOXES = new Set(["mvhd", "tkhd", "mdhd"]);
const MAX_MOOV_SIZE = 64 * 1024 * 1024;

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

// Walks moov and patches mvhd/tkhd/mdhd dates in place. Returns true if
// anything changed. Only dates that are unset (0) are filled in.
export function patchMoovDates(buffer, unixSeconds) {
  const view = new DataView(buffer);
  const qtTime = BigInt(Math.floor(unixSeconds) + QT_EPOCH_OFFSET);
  let changed = false;

  const walk = (start, end) => {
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
        walk(body, offset + size);
      } else if (TIME_BOXES.has(type)) {
        const version = view.getUint8(body);
        if (version === 1 && body + 20 <= offset + size) {
          if (view.getBigUint64(body + 4) === 0n) {
            view.setBigUint64(body + 4, qtTime);
            view.setBigUint64(body + 12, qtTime);
            changed = true;
          }
        } else if (version === 0 && body + 12 <= offset + size) {
          if (view.getUint32(body + 4) === 0 && qtTime <= 0xffffffffn) {
            view.setUint32(body + 4, Number(qtTime));
            view.setUint32(body + 8, Number(qtTime));
            changed = true;
          }
        }
      }
      offset += size;
    }
  };

  walk(0, buffer.byteLength);
  return changed;
}

// Returns a blob whose embedded creation date is set to lastModified when the
// video doesn't already carry one. Never throws; falls back to the input blob.
export async function ensureVideoCreationDate(blob, { name, type, lastModified }) {
  if (!lastModified || !isIsoBmffVideo(name, type)) return blob;
  try {
    const moov = await findTopLevelBox(blob, "moov");
    if (!moov || moov.size > MAX_MOOV_SIZE) return blob;

    const buffer = await blob.slice(moov.offset, moov.offset + moov.size).arrayBuffer();
    if (!patchMoovDates(buffer, lastModified / 1000)) return blob;

    return new Blob(
      [blob.slice(0, moov.offset), buffer, blob.slice(moov.offset + moov.size)],
      { type: blob.type }
    );
  } catch (err) {
    console.warn("Could not inspect video metadata:", err);
    return blob;
  }
}
