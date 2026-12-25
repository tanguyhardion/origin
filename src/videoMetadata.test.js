import test from "node:test";
import assert from "node:assert/strict";
import { isIsoBmffVideo, looksLikeFreshExport, readVideoCreationDate, restoreVideoDate } from "./videoMetadata.js";

const QT_OFFSET = 2082844800;

function box(type, ...payloads) {
  const body = Buffer.concat(payloads);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + body.length, 0);
  header.write(type, 4, "latin1");
  return Buffer.concat([header, body]);
}

function timeBox(type, creation) {
  const b = Buffer.alloc(24); // version 0, flags, creation, modification, ...
  b.writeUInt32BE(creation, 4);
  b.writeUInt32BE(creation, 8);
  return box(type, b);
}

function makeMp4(creation, ...metadata) {
  const moov = box(
    "moov",
    timeBox("mvhd", creation),
    box("trak", timeBox("tkhd", creation), box("mdia", timeBox("mdhd", creation))),
    ...metadata
  );
  return Buffer.concat([box("ftyp", Buffer.from("isom")), box("mdat", Buffer.alloc(32, 7)), moov]);
}

function readTimes(buf) {
  const out = {};
  for (const t of ["mvhd", "tkhd", "mdhd"]) {
    const i = buf.indexOf(t, 0, "latin1");
    out[t] = buf.readUInt32BE(i + 4 + 4);
  }
  return out;
}

test("isIsoBmffVideo detects mp4/mov", () => {
  assert.ok(isIsoBmffVideo("clip.MOV", ""));
  assert.ok(isIsoBmffVideo("x", "video/mp4"));
  assert.ok(!isIsoBmffVideo("photo.jpg", "image/jpeg"));
});

test("fills missing video creation dates from lastModified", async () => {
  const lastModified = Date.UTC(2024, 5, 1, 12, 0, 0);
  const input = new Blob([makeMp4(0)], { type: "video/mp4" });
  const { blob: out } = await restoreVideoDate(input, { name: "a.mp4", type: "video/mp4", lastModified });
  const buf = Buffer.from(await out.arrayBuffer());
  const expected = lastModified / 1000 + QT_OFFSET;
  assert.deepEqual(readTimes(buf), { mvhd: expected, tkhd: expected, mdhd: expected });
  assert.equal(buf.length, input.size);
  assert.equal(out.type, "video/mp4");
});

test("keeps existing embedded dates untouched", async () => {
  const existing = 3_700_000_000;
  const input = new Blob([makeMp4(existing)]);
  const { blob: out } = await restoreVideoDate(input, { name: "a.mov", type: "", lastModified: Date.now() });
  assert.equal(out, input);
});

test("ignores non-video files", async () => {
  const input = new Blob([Buffer.from("not a video")]);
  const { blob: out } = await restoreVideoDate(input, { name: "a.jpg", type: "image/jpeg", lastModified: Date.now() });
  assert.equal(out, input);
});

test("readVideoCreationDate returns the embedded date", async () => {
  const secs = Date.UTC(2023, 0, 1) / 1000;
  const file = new File([makeMp4(secs + QT_OFFSET)], "a.mov", { type: "video/quicktime" });
  assert.equal((await readVideoCreationDate(file)).getTime(), secs * 1000);
});

test("looksLikeFreshExport flags videos dated just now", async () => {
  const now = Date.now();
  const nowQt = Math.floor(now / 1000) + QT_OFFSET;
  const oldQt = Math.floor(Date.UTC(2023, 0, 1) / 1000) + QT_OFFSET;
  const fresh = new File([makeMp4(nowQt)], "a.mov", { lastModified: now });
  const original = new File([makeMp4(oldQt)], "a.mov", { lastModified: now });
  const oldFile = new File([makeMp4(oldQt)], "a.mov", { lastModified: Date.UTC(2023, 0, 1) });
  assert.equal(await looksLikeFreshExport(fresh, now), true);
  assert.equal(await looksLikeFreshExport(original, now), false);
  assert.equal(await looksLikeFreshExport(oldFile, now), false);
});

// Apple's metadata box: a list of tag names, then their values.
function appleTags(tags) {
  const u32 = (value) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(value);
    return b;
  };
  const keys = Object.keys(tags).map((name) => box("mdta", Buffer.from(name)));
  const values = Object.values(tags).map((value, i) => {
    const item = box("item", box("data", u32(1), u32(0), Buffer.from(value)));
    item.writeUInt32BE(i + 1, 4);
    return item;
  });
  return box("meta", box("keys", u32(0), u32(keys.length), ...keys), box("ilst", ...values));
}

const TAKEN = Date.UTC(2024, 5, 1, 10, 0, 0);
const taggedVideo = (headerTime) =>
  makeMp4(
    headerTime / 1000 + QT_OFFSET,
    appleTags({
      "com.apple.quicktime.location.ISO6709": "+48.8566+002.3522+035.000/",
      "com.apple.quicktime.creationdate": "2024-06-01T12:00:00+0200",
      "com.apple.quicktime.software": "18.1",
    })
  );

test("an iPhone export gets its original date back from Apple's tag", async () => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const file = new File([taggedVideo(now)], "IMG_1.MOV", { type: "video/quicktime", lastModified: now });
  assert.equal((await readVideoCreationDate(file)).getTime(), TAKEN);
  assert.equal(await looksLikeFreshExport(file, now), false);

  const { blob, lastModified } = await restoreVideoDate(file, file);
  const expected = TAKEN / 1000 + QT_OFFSET;
  assert.deepEqual(readTimes(Buffer.from(await blob.arrayBuffer())), {
    mvhd: expected,
    tkhd: expected,
    mdhd: expected,
  });
  assert.equal(blob.size, file.size);
  assert.equal(lastModified, TAKEN);
});

test("an original iPhone video is left untouched", async () => {
  const input = new Blob([taggedVideo(TAKEN + 2000)]);
  const out = await restoreVideoDate(input, { name: "a.mov", type: "", lastModified: 5 });
  assert.deepEqual(out, { blob: input, lastModified: 5 });
  assert.equal(out.blob, input);
});
