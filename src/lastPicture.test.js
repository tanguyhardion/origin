import test from "node:test";
import assert from "node:assert/strict";
import { loadLastPicture, saveLastPicture } from "./lastPicture.js";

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
