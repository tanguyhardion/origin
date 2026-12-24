// Writes received files to the browser's private storage (OPFS). It lives in a
// worker because createSyncAccessHandle, the only writing API that older iPhones
// support, isn't available on the main thread.

const handles = new Map();
let queue = Promise.resolve();

async function run({ op, dir, key, buffer }) {
  if (op === "write") {
    const entry = handles.get(key);
    const data = new Uint8Array(buffer);
    const written = entry.handle.write(data, { at: entry.offset });
    if (written !== data.byteLength) throw new DOMException("Storage is full", "QuotaExceededError");
    entry.offset += written;
    return;
  }

  if (op === "close") {
    const { handle } = handles.get(key);
    handles.delete(key);
    try {
      handle.flush();
    } finally {
      handle.close();
    }
    return;
  }

  const root = await navigator.storage.getDirectory();
  const received = await root.getDirectoryHandle("received", { create: true });
  const folder = await received.getDirectoryHandle(dir, { create: true });

  if (op === "open") {
    const file = await folder.getFileHandle(key, { create: true });
    handles.set(key, { handle: await file.createSyncAccessHandle(), offset: 0 });
  }

  if (op === "remove") {
    handles.get(key)?.handle.close();
    handles.delete(key);
    await folder.removeEntry(key);
  }
}

self.onmessage = ({ data }) => {
  // One at a time, so writes never overtake the open they depend on.
  queue = queue.then(() => run(data)).then(
    () => self.postMessage({ seq: data.seq }),
    (err) => self.postMessage({ seq: data.seq, error: { name: err.name, message: err.message } })
  );
};
