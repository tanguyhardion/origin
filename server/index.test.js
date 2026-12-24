import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const PORT = 3917;

async function join(role) {
  const socket = new WebSocket(`ws://127.0.0.1:${PORT}`);
  socket.messages = [];
  socket.onmessage = (event) => socket.messages.push(JSON.parse(event.data));
  await once(socket, "open");
  socket.send(JSON.stringify({ type: "join", code: "ROOM", role }));
  return socket;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

test("closing a replaced socket does not evict its replacement", async (t) => {
  const server = spawn(process.execPath, [fileURLToPath(new URL("index.js", import.meta.url))], {
    env: { ...process.env, PORT: String(PORT) },
  });
  t.after(() => server.kill());
  await once(server.stdout, "data");

  const sender = await join("sender");
  const stale = await join("receiver");
  await settle();
  const fresh = await join("receiver");
  await settle();
  stale.close();
  await settle();
  sender.send(JSON.stringify({ type: "signal", code: "ROOM", role: "sender", data: 1 }));
  await settle();

  assert.deepEqual(fresh.messages.at(-1), { type: "signal", data: 1 });
  assert.ok(!sender.messages.some((message) => message.type === "error"));
  sender.close();
  fresh.close();
});
