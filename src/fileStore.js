// Stores received files on disk (OPFS) while they arrive, so large videos don't
// have to fit in memory. Falls back to memory where that isn't available, such as
// in some private browsing modes.

const tabId = globalThis.crypto?.randomUUID?.() ?? "";
const pending = new Map();
let worker = null;
let nextSeq = 0;
let ready = null;

function call(op, key, buffer) {
  return new Promise((resolve, reject) => {
    const seq = nextSeq++;
    pending.set(seq, { resolve, reject });
    worker.postMessage({ seq, op, dir: tabId, key, buffer }, buffer ? [buffer] : []);
  });
}

function startWorker() {
  worker = new Worker(new URL("./fileStore.worker.js", import.meta.url), { type: "module" });
  worker.onmessage = ({ data }) => {
    const { resolve, reject } = pending.get(data.seq);
    pending.delete(data.seq);
    if (data.error) reject(new DOMException(data.error.message, data.error.name));
    else resolve();
  };
  worker.onerror = () => {
    pending.forEach(({ reject }) => reject(new Error("File storage stopped working")));
    pending.clear();
  };
}

const lockName = (id) => `origin-received-${id}`;

async function receivedFolder() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle("received", { create: true });
}

// Each open tab holds a lock on its folder; a folder nobody holds is left over.
async function removeLeftovers() {
  const folder = await receivedFolder();
  const ids = [];
  for await (const id of folder.keys()) ids.push(id);
  for (const id of ids) {
    if (id === tabId) continue;
    await navigator.locks.request(lockName(id), { ifAvailable: true }, async (lock) => {
      if (lock) await folder.removeEntry(id, { recursive: true });
    });
  }
}

async function prepare() {
  try {
    if (!navigator.storage?.getDirectory || !navigator.locks || !tabId) return false;

    await new Promise((resolve, reject) => {
      navigator.locks
        .request(lockName(tabId), () => {
          resolve();
          return new Promise(() => {}); // held until the tab closes
        })
        .catch(reject);
    });

    startWorker();
    await call("open", "probe");
    await call("write", "probe", new ArrayBuffer(1));
    await call("remove", "probe");
  } catch (err) {
    console.warn("On-disk storage unavailable, keeping received files in memory:", err);
    return false;
  }

  removeLeftovers().catch((err) => console.warn("Could not clean up old files:", err));
  return true;
}

export function prepareFileStore() {
  ready ??= prepare();
  return ready;
}

export function memoryWriter() {
  let chunks = [];
  return {
    async write(buffer) {
      chunks.push(buffer);
    },
    async close(type) {
      return { blob: new Blob(chunks, { type }), remove() {} };
    },
    async abort() {
      chunks = [];
    },
  };
}

async function diskWriter() {
  const key = crypto.randomUUID();
  await call("open", key);
  return {
    write: (buffer) => call("write", key, buffer),
    async close(type) {
      await call("close", key);
      const folder = await (await receivedFolder()).getDirectoryHandle(tabId);
      const file = await (await folder.getFileHandle(key)).getFile();
      return {
        blob: file.slice(0, file.size, type),
        // Delayed so a download that was just started can finish reading the file.
        remove: () => setTimeout(() => call("remove", key).catch(() => {}), 60000),
      };
    },
    abort: () => call("remove", key),
  };
}

// Returns immediately; writes queue up in order until the file is open.
export function openFileWriter() {
  const writer = prepareFileStore().then((onDisk) => (onDisk ? diskWriter() : memoryWriter()));
  writer.catch(() => {}); // reported by the first write or close
  return {
    write: (buffer) => writer.then((w) => w.write(buffer)),
    close: (type) => writer.then((w) => w.close(type)),
    abort: () => writer.then((w) => w.abort()),
  };
}
