import test from "node:test";
import assert from "node:assert/strict";
import { ensureVideoCreationDate, isIsoBmffVideo } from "./videoMetadata.js";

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

function makeMp4(creation) {
  const moov = box(
    "moov",
    timeBox("mvhd", creation),
    box("trak", timeBox("tkhd", creation), box("mdia", timeBox("mdhd", creation)))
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
  const out = await ensureVideoCreationDate(input, { name: "a.mp4", type: "video/mp4", lastModified });
  const buf = Buffer.from(await out.arrayBuffer());
  const expected = lastModified / 1000 + QT_OFFSET;
  assert.deepEqual(readTimes(buf), { mvhd: expected, tkhd: expected, mdhd: expected });
  assert.equal(buf.length, input.size);
  assert.equal(out.type, "video/mp4");
});

test("keeps existing embedded dates untouched", async () => {
  const existing = 3_700_000_000;
  const input = new Blob([makeMp4(existing)]);
  const out = await ensureVideoCreationDate(input, { name: "a.mov", type: "", lastModified: Date.now() });
  assert.equal(out, input);
});

test("ignores non-video files", async () => {
  const input = new Blob([Buffer.from("not a video")]);
  const out = await ensureVideoCreationDate(input, { name: "a.jpg", type: "image/jpeg", lastModified: Date.now() });
  assert.equal(out, input);
});
