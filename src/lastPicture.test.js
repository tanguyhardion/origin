import test from "node:test";
import assert from "node:assert/strict";
import { addPreview, loadLastPicture, saveLastPicture } from "./lastPicture.js";

const store = new Map();
Object.defineProperty(globalThis, "localStorage", {
  value: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
});

test("remembers the newest picture, not the latest transfer", () => {
  assert.equal(loadLastPicture("k"), null);
  saveLastPicture("k", { name: "new", takenAt: 20 });
  assert.deepEqual(saveLastPicture("k", { name: "old", takenAt: 10 }), { name: "new", takenAt: 20 });
  assert.deepEqual(loadLastPicture("k"), { name: "new", takenAt: 20 });
});

test("ignores malformed pictures", () => {
  store.set("bad", "{oops");
  assert.equal(loadLastPicture("bad"), null);
  assert.equal(saveLastPicture("bad", { name: {}, takenAt: "x" }), null);
});

test("a preview is stored with its picture and never with a newer one", () => {
  const old = saveLastPicture("p", { name: "old", takenAt: 10 });
  addPreview("p", old, "data:old");
  assert.equal(saveLastPicture("p", { name: "older", takenAt: 5 }).preview, "data:old");

  const newer = saveLastPicture("p", { name: "newer", takenAt: 20 });
  assert.equal(newer.preview, undefined);
  assert.deepEqual(addPreview("p", old, "data:old"), newer);
  assert.deepEqual(loadLastPicture("p"), newer);
});
