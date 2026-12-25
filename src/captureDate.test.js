import test from "node:test";
import assert from "node:assert/strict";
import { readCaptureDate } from "./captureDate.js";

const PICKED = Date.UTC(2025, 0, 1);
const DAY = 24 * 60 * 60 * 1000;

function exif(date, zone, littleEndian) {
  const b = Buffer.alloc(100);
  const u16 = (v, o) => (littleEndian ? b.writeUInt16LE(v, o) : b.writeUInt16BE(v, o));
  const u32 = (v, o) => (littleEndian ? b.writeUInt32LE(v, o) : b.writeUInt32BE(v, o));
  const entry = (o, tag, type, count, value) => {
    u16(tag, o);
    u16(type, o + 2);
    u32(count, o + 4);
    u32(value, o + 8);
  };
  b.write(littleEndian ? "II" : "MM", 0, "latin1");
  u16(42, 2);
  u32(8, 4);
  u16(1, 8);
  entry(10, 0x8769, 4, 1, 26);
  u16(zone ? 2 : 1, 26);
  entry(28, 0x9003, 2, 20, 60);
  if (zone) entry(40, 0x9011, 2, 7, 80);
  b.write(date, 60, "latin1");
  b.write(zone, 80, "latin1");
  return Buffer.concat([Buffer.from("Exif\0\0", "latin1"), b]);
}

const photo = (parts, lastModified = PICKED, name = "a.jpg", type = "image/jpeg") =>
  new File(parts, name, { type, lastModified });

for (const littleEndian of [true, false]) {
  test(`reads the EXIF date (${littleEndian ? "little" : "big"} endian)`, async () => {
    const file = photo([Buffer.alloc(20), exif("2024:06:01 12:00:00", "+02:00", littleEndian)]);
    assert.equal(await readCaptureDate(file, PICKED), Date.UTC(2024, 5, 1, 10));
  });
}

test("skips the Exif label in a HEIC item list and reads zoneless dates as local", async () => {
  const label = Buffer.from("Exif\0\0\0\0\x15infe", "latin1");
  const file = photo([label, exif("2024:06:01 12:00:00", "", false)], PICKED, "a.heic", "");
  assert.equal(await readCaptureDate(file, PICKED), new Date(2024, 5, 1, 12).getTime());
});

test("falls back to the file date unless it looks like the pick time", async () => {
  assert.equal(await readCaptureDate(photo(["x"], PICKED - DAY), PICKED), PICKED - DAY);
  assert.equal(await readCaptureDate(photo(["x"], PICKED - 1000), PICKED), null);
});

test("ignores EXIF dates in the future and damaged EXIF", async () => {
  const future = exif("2099:01:01 00:00:00", "", true);
  assert.equal(await readCaptureDate(photo([future], PICKED - DAY), PICKED), PICKED - DAY);
  const damaged = exif("2024:06:01 12:00:00", "", true).subarray(0, 30);
  assert.equal(await readCaptureDate(photo([damaged], PICKED - DAY), PICKED), PICKED - DAY);
});

test("ignores files that are not pictures", async () => {
  const file = photo(["x"], PICKED - DAY, "a.pdf", "application/pdf");
  assert.equal(await readCaptureDate(file, PICKED), null);
});
