import { isIsoBmffVideo } from "./videoMetadata.js";

// Sharp enough to zoom into, small enough for localStorage.
const MAX_SIDE = 1280;
const QUALITY = 0.7;
const TIMEOUT_MS = 15000;

function waitFor(target, event) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), TIMEOUT_MS);
    const settle = (finish) => (value) => {
      clearTimeout(timer);
      finish(value);
    };
    target.addEventListener(event, settle(resolve), { once: true });
    target.addEventListener("error", settle(() => reject(new Error("Unsupported format"))), {
      once: true,
    });
  });
}

function draw(source, width, height) {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  // JPEG has no transparency; without this it would turn black.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", QUALITY);
}

async function drawImage(url) {
  const image = new Image();
  const loaded = waitFor(image, "load");
  image.src = url;
  await loaded;
  return draw(image, image.naturalWidth, image.naturalHeight);
}

async function drawVideoFrame(url) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    const loaded = waitFor(video, "loadedmetadata");
    video.src = url;
    await loaded;
    const seeked = waitFor(video, "seeked");
    video.currentTime = Math.min(0.1, video.duration / 2 || 0.1);
    await seeked;
    return draw(video, video.videoWidth, video.videoHeight);
  } finally {
    video.removeAttribute("src");
    video.load();
  }
}

// Returns a reduced JPEG of a photo or video frame as a data URL, or null if
// this browser can't display the format.
export async function createPreview(blob, name) {
  const isVideo = blob.type.startsWith("video/") || isIsoBmffVideo(name, blob.type);
  const url = URL.createObjectURL(blob);
  try {
    return await (isVideo ? drawVideoFrame(url) : drawImage(url));
  } catch (error) {
    console.warn("Could not create a preview:", error);
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
