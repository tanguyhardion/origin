import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

async function startServer(t, port) {
  const server = spawn(process.execPath, [fileURLToPath(new URL("index.js", import.meta.url))], {
    env: { ...process.env, PORT: String(port) },
  });
  t.after(() => server.kill());
  await once(server.stdout, "data");

  return async function connect(join) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    socket.messages = [];
    socket.onmessage = (event) => socket.messages.push(JSON.parse(event.data));
    t.after(() => socket.close());
    await once(socket, "open");
    if (join) socket.send(JSON.stringify({ type: "join", code: "ROOM", ...join }));
    return socket;
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
const signal = (role, data) => JSON.stringify({ type: "signal", code: "ROOM", role, data });

test("closing a replaced socket does not evict its replacement", async (t) => {
  const connect = await startServer(t, 3917);
  const sender = await connect({ role: "sender", clientId: "s" });
  const stale = await connect({ role: "receiver", clientId: "r" });
  await settle();
  const fresh = await connect({ role: "receiver", clientId: "r" });
  await settle();
  stale.close();
  await settle();
  sender.send(signal("sender", 1));
  await settle();

  assert.deepEqual(fresh.messages.at(-1), { type: "signal", data: 1 });
  assert.ok(!sender.messages.some((message) => message.type === "error"));
});

test("a second device cannot join or inject signals", async (t) => {
  const connect = await startServer(t, 3918);
  const sender = await connect({ role: "sender", clientId: "s" });
  const receiver = await connect({ role: "receiver", clientId: "r" });
  await settle();
  const intruder = await connect({ role: "receiver", clientId: "x" });
  const lurker = await connect();
  await settle();
  intruder.send(signal("receiver", "intruder"));
  lurker.send(signal("receiver", "lurker"));
  lurker.send("null");
  sender.send(signal("sender", "hi"));
  await settle();

  assert.equal(intruder.messages.length, 1);
  assert.equal(intruder.messages[0].fatal, true);
  assert.deepEqual(receiver.messages.at(-1), { type: "signal", data: "hi" });
  assert.ok(!sender.messages.some((message) => message.type === "signal"));
});

test("repeated joins are limited", async (t) => {
  const connect = await startServer(t, 3919);
  const sockets = await Promise.all(
    Array.from({ length: 31 }, (_, i) => connect({ code: `GUESS${i}`, role: "receiver" }))
  );
  await settle();
  const refused = sockets.filter((socket) => socket.messages.some((message) => message.fatal));
  assert.equal(refused.length, 1);
});
