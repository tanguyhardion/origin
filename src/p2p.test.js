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
  assert.deepEqual(FakeSocket.all[1].sent, [{ type: "join", role: "sender", code: "ABC" }]);
  assert.deepEqual(events, ["reconnecting", "waiting-for-receiver"]);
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
  await assert.rejects(transfer.sendFiles([new File(["data"], "a.txt")]), /Connection lost/);
  transfer.destroy();
});
