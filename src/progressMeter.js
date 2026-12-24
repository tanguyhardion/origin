const EMIT_EVERY_MS = 250;
const SPEED_WINDOW_MS = 5000;
const MIN_SPEED_SPAN_MS = 1000;

// Turns byte counts of a whole transfer into throttled progress reports with a
// recent-average speed and time left.
export class ProgressMeter {
  constructor({ totalBytes, fileCount, onProgress, now = () => performance.now() }) {
    this.totalBytes = totalBytes;
    this.fileCount = fileCount;
    this.onProgress = onProgress;
    this.now = now;
    this.filesDone = -1;
    this.lastEmit = -Infinity;
    this.samples = [];
  }

  update(bytes, filesDone) {
    const time = this.now();
    if (filesDone === this.filesDone && time - this.lastEmit < EMIT_EVERY_MS) return;
    this.filesDone = filesDone;
    this.lastEmit = time;

    this.samples.push({ time, bytes });
    while (this.samples.length > 2 && time - this.samples[0].time > SPEED_WINDOW_MS) {
      this.samples.shift();
    }
    const [first] = this.samples;
    const span = time - first.time;
    const speed = span >= MIN_SPEED_SPAN_MS ? ((bytes - first.bytes) / span) * 1000 : 0;

    this.onProgress?.({
      percent: this.totalBytes ? Math.min(100, Math.floor((bytes / this.totalBytes) * 100)) : 0,
      bytes: Math.min(bytes, this.totalBytes),
      totalBytes: this.totalBytes,
      filesDone,
      fileCount: this.fileCount,
      speed,
      secondsLeft: speed > 0 ? Math.max(0, this.totalBytes - bytes) / speed : null,
    });
  }
}
