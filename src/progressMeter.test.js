import test from "node:test";
import assert from "node:assert/strict";
import { ProgressMeter } from "./progressMeter.js";

test("reports speed and time left, at most every 250 ms", () => {
  let time = 0;
  const reports = [];
  const meter = new ProgressMeter({
    totalBytes: 1000,
    fileCount: 2,
    onProgress: (value) => reports.push(value),
    now: () => time,
  });
  meter.update(0, 0);
  time = 100;
  meter.update(10, 0);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].secondsLeft, null);

  time = 2000;
  meter.update(200, 1);
  const { speed, secondsLeft, percent, filesDone } = reports.at(-1);
  assert.deepEqual({ speed, secondsLeft, percent, filesDone }, {
    speed: 100,
    secondsLeft: 8,
    percent: 20,
    filesDone: 1,
  });
});
