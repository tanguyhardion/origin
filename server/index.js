import express from "express";
import { networkInterfaces } from "node:os";
import { WebSocketServer } from "ws";

const app = express();
const port = Number(process.env.PORT || 3001);

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

const server = app.listen(port, "0.0.0.0", () => {
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((entry) => entry && entry.family === "IPv4" && !entry.internal)
    .map((entry) => entry.address);

  console.log(`Origin signaling server listening on 0.0.0.0:${port}`);
  ips.forEach((ip) => {
    console.log(`Local network URL: ws://${ip}:${port}`);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
const rooms = new Map();

// Slows down anyone guessing codes. The forwarded address can be faked, so the
// length of the code remains the real protection.
const JOINS_PER_MINUTE = 30;
const joinCounts = new Map();
setInterval(() => joinCounts.clear(), 60000);

function tooManyJoins(address) {
  const count = (joinCounts.get(address) || 0) + 1;
  joinCounts.set(address, count);
  return count > JOINS_PER_MINUTE;
}

// Drop sockets that vanished without closing (sleeping phones), and keep idle ones open.
const HEARTBEAT_MS = 30000;
setInterval(() => {
  for (const client of wss.clients) {
    if (!client.isAlive) {
      client.terminate();
      continue;
    }
    client.isAlive = false;
    client.ping();
  }
}, HEARTBEAT_MS);

function send(ws, payload) {
  if (ws && ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function getRoom(code) {
  if (!rooms.has(code)) {
    rooms.set(code, { sender: null, receiver: null });
  }
  return rooms.get(code);
}

function cleanupRoom(code) {
  const room = rooms.get(code);
  if (room && !room.sender && !room.receiver) {
    rooms.delete(code);
  }
}

wss.on("connection", (ws, request) => {
  const address =
    request.headers["x-forwarded-for"]?.split(",")[0].trim() || request.socket.remoteAddress;
  let joinedCode = "";
  let joinedRole = "";

  ws.on("error", () => {}); // "close" follows; unhandled, it would stop the server
  ws.isAlive = true;
  ws.on("pong", () => {
    ws.isAlive = true;
  });

  ws.on("message", (raw) => {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      send(ws, { type: "error", message: "Invalid JSON" });
      return;
    }
    if (!message) return;

    if (message.type === "join") {
      const { code, role, clientId } = message;
      if (joinedCode || typeof code !== "string" || !code || code.length > 64 || (role !== "sender" && role !== "receiver")) {
        send(ws, { type: "error", message: "Invalid join payload" });
        return;
      }

      if (tooManyJoins(address)) {
        send(ws, {
          type: "error",
          fatal: true,
          message: "Too many connection attempts. Wait a minute and try again.",
        });
        return;
      }

      // Only the device already holding the slot may take it over, to reconnect.
      const room = getRoom(code);
      if (room[role] && room[role].clientId !== clientId) {
        send(ws, {
          type: "error",
          fatal: true,
          message: "Another device is already connected with this code.",
        });
        return;
      }

      joinedCode = code;
      joinedRole = role;
      ws.clientId = clientId;
      room[role] = ws;

      const otherRole = role === "sender" ? "receiver" : "sender";
      const otherPeer = room[otherRole];
      if (otherPeer) {
        send(ws, { type: "peer-ready" });
        send(otherPeer, { type: "peer-ready" });
      }

      return;
    }

    // Relay only for sockets that hold a slot, whatever the message claims.
    const room = rooms.get(joinedCode);
    if (!room || room[joinedRole] !== ws) return;
    const target = joinedRole === "sender" ? room.receiver : room.sender;

    if (message.type === "signal") {
      send(target, { type: "signal", data: message.data });
      return;
    }

    if (message.type === "fallback-internet") {
      send(target, { type: "fallback-internet" });
    }
  });

  ws.on("close", () => {
    if (!joinedCode || !joinedRole) return;
    const room = rooms.get(joinedCode);
    // A reconnected socket may already hold this slot: leave it alone.
    if (!room || room[joinedRole] !== ws) return;

    room[joinedRole] = null;
    const otherRole = joinedRole === "sender" ? "receiver" : "sender";
    send(room[otherRole], { type: "error", message: "Peer disconnected" });
    cleanupRoom(joinedCode);
  });
});
