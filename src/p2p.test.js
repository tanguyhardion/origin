import test from "node:test";
import assert from "node:assert/strict";
import { P2PTransfer } from "./p2p.js";

class FakeSocket {
  static OPEN = 1;
  static all = [];
  readyState = 1;
  sent = [];
  constructor() {
    FakeSocket.all.push(this);
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
}
globalThis.WebSocket = FakeSocket;

function start(events) {
  FakeSocket.all = [];
  const transfer = new P2PTransfer({
    code: "ABC",
    role: "sender",
    serverUrl: "ws://test",
    onStatus: (status) => events.push(status),
  });
  transfer.connect();
  return transfer;
}

test("destroy silences the old socket", () => {
  const events = [];
  const transfer = start(events);
  const socket = FakeSocket.all[0];
  transfer.destroy();
  assert.equal(socket.onclose, null);
  assert.deepEqual(events, []);
});

test("rejoins the same code after the signaling socket drops", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = [];
  const transfer = start(events);
  FakeSocket.all[0].onclose();
  t.mock.timers.tick(1000);
  FakeSocket.all[1].onopen();
  const [{ clientId, ...join }] = FakeSocket.all[1].sent;
  assert.ok(clientId);
  assert.deepEqual(join, { type: "join", role: "sender", code: "ABC" });
  assert.deepEqual(events, ["reconnecting", "waiting-for-receiver"]);
  transfer.destroy();
});

test("a refused device stops instead of reconnecting", async () => {
  const events = [];
  const transfer = start(events);
  const socket = FakeSocket.all[0];
  await socket.onmessage({ data: JSON.stringify({ type: "error", fatal: true, message: "no" }) });
  assert.equal(socket.onclose, null);
  assert.equal(transfer.reconnectTimer, null);
  assert.deepEqual(events, ["failed"]);
  transfer.destroy();
});

test("a signaling drop leaves an open direct link ready", () => {
  const events = [];
  const transfer = start(events);
  transfer.channel = { readyState: "open", close() {} };
  FakeSocket.all[0].onclose();
  assert.deepEqual(events, []);
  transfer.destroy();
});

test("sending fails instead of hanging when the channel closes", async () => {
  const transfer = start([]);
  const channel = {
    readyState: "open",
    bufferedAmount: 0,
    send() {
      this.bufferedAmount = 10;
      setTimeout(() => (this.readyState = "closed"), 10);
    },
    addEventListener() {},
    removeEventListener() {},
    close() {},
  };
  transfer.channel = channel;
  transfer.peerConfirms = true;
  await assert.rejects(transfer.sendFiles([entry("a", "data")]), /Connection lost/);
  transfer.destroy();
});

function entry(id, text) {
  return { id, file: new File([text], `${id}.txt`) };
}

// Joins a sender and a receiver with an in-memory channel.
function link({ sender: senderOptions, receiver: receiverOptions }) {
  const make = (role, options) => new P2PTransfer({ code: "ABC", role, serverUrl: "", ...options });
  const sender = make("sender", senderOptions);
  const receiver = make("receiver", receiverOptions);
  const channel = (peer) => ({
    readyState: "open",
    bufferedAmount: 0,
    send: (data) => queueMicrotask(() => peer.channel?.onmessage({ data })),
    addEventListener() {},
    removeEventListener() {},
    close() {},
  });
  sender.channel = channel(receiver);
  receiver.channel = channel(sender);
  sender.bindChannel();
  receiver.bindChannel();
  sender.peerConfirms = true;
  return { sender, receiver };
}

test("sending resolves only after every file is saved and confirmed", async () => {
  const saved = [];
  const confirmed = [];
  const { sender } = link({
    sender: { onConfirmed: (id) => confirmed.push(id) },
    receiver: {
      onFile: async ({ id, blob }) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        saved.push([id, await blob.text()]);
      },
    },
  });
  const big = "x".repeat(200 * 1024);
  await sender.sendFiles([entry("a", big), entry("empty", ""), entry("b", "hello")]);
  assert.deepEqual(Object.fromEntries(saved), { a: big, empty: "", b: "hello" });
  assert.deepEqual([...confirmed].sort(), ["a", "b", "empty"]);
});

test("a transfer larger than the unstored window completes", async () => {
  let size = 0;
  const { sender } = link({ sender: {}, receiver: { onFile: ({ blob }) => (size = blob.size) } });
  const file = new File([new Uint8Array(40 * 1024 * 1024)], "big.bin");
  await sender.sendFiles([{ id: "big", file }]);
  assert.equal(size, file.size);
});

test("a file the receiver cannot save is reported and never confirmed", async () => {
  const confirmed = [];
  const { sender } = link({
    sender: { onConfirmed: (id) => confirmed.push(id) },
    receiver: {
      openWriter: () => ({
        write: async () => {
          throw new DOMException("full", "QuotaExceededError");
        },
        close: async () => {
          throw new Error("closed");
        },
        abort: async () => {},
      }),
    },
  });
  await assert.rejects(sender.sendFiles([entry("a", "data")]), /not enough free storage/);
  assert.deepEqual(confirmed, []);
});

test("a file the receiver already has is confirmed without a duplicate", async () => {
  const saved = [];
  const { sender } = link({
    sender: {},
    receiver: { hasFile: (id) => id === "a", onFile: ({ id }) => saved.push(id) },
  });
  await sender.sendFiles([entry("a", "data"), entry("b", "data")]);
  assert.deepEqual(saved, ["b"]);
});

for (const side of ["sender", "receiver"]) {
  test(`cancelling on the ${side} stops both sides and keeps confirmed files`, async () => {
    const confirmed = [];
    const progress = { sender: [], receiver: [] };
    const peers = link({
      sender: {
        onConfirmed: (id) => {
          confirmed.push(id);
          peers[side].cancel();
        },
        onProgress: (value) => progress.sender.push(value),
      },
      receiver: { onProgress: (value) => progress.receiver.push(value) },
    });
    const big = { id: "big", file: new File([new Uint8Array(40 * 1024 * 1024)], "big.bin") };
    await assert.rejects(peers.sender.sendFiles([entry("a", "data"), big]), /cancelled/);
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.deepEqual(confirmed, ["a"]);
    assert.equal(progress.sender.at(-1), null);
    assert.equal(progress.receiver.at(-1), null);
    assert.equal(peers.receiver.currentInbound, null);

    // The same link can be used again.
    peers.sender.onConfirmed = (id) => confirmed.push(id);
    await peers.sender.sendFiles([entry("b", "data")]);
    assert.deepEqual(confirmed, ["a", "b"]);
  });
}

const picture = (id, takenAt) => ({
  id,
  file: new File(["data"], `${id}.jpg`, { type: "image/jpeg", lastModified: takenAt }),
});

test("both sides learn the newest picture by date, not by order", async () => {
  const newest = { sender: [], receiver: [] };
  const files = [];
  const { sender } = link({
    sender: { onNewestPicture: (value, file) => newest.sender.push(value) && files.push(file.name) },
    receiver: { onNewestPicture: (value) => newest.receiver.push(value) },
  });
  await sender.sendFiles([picture("a", 1000), picture("b", 3000), picture("c", 2000)]);
  await sender.sendFiles([entry("text", "not a picture")]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const expected = [{ id: "b", name: "b.jpg", takenAt: 3000 }];
  assert.deepEqual(newest, { sender: expected, receiver: expected });
  assert.deepEqual(files, ["b.jpg"]);
});

test("the newest picture is reported only once an interrupted batch is finished", async () => {
  const newest = [];
  const { sender } = link({
    sender: {
      onNewestPicture: (value) => newest.push(value),
      onConfirmed: () => sender.cancel(),
    },
    receiver: {},
  });
  const big = { id: "big", file: new File([new Uint8Array(40 * 1024 * 1024)], "big.bin") };
  await assert.rejects(sender.sendFiles([picture("new", 3000), big]), /cancelled/);
  assert.deepEqual(newest, []);

  sender.onConfirmed = null;
  await sender.sendFiles([picture("old", 1000)]);
  assert.deepEqual(newest, [{ id: "new", name: "new.jpg", takenAt: 3000 }]);
});
