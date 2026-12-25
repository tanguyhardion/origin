# Origin

Origin is a mobile-first direct transfer app for moving original photos and videos between two devices.

By default, Origin attempts a direct LAN path (shared WiFi/hotspot) for fastest transfer. If LAN peer connectivity fails, it automatically retries through an Internet-capable WebRTC path.

Files do **not** pass through cloud storage. They are transferred over WebRTC data channels directly to the receiver device.

## Project structure

- `src/` — React sender/receiver UI
- `server/` — Node.js signaling server (`express` + `ws`) used only to exchange WebRTC signaling messages

## Local setup

Install dependencies for both frontend and signaling server from the repo root:

```bash
npm install
```

Run the signaling server:

```bash
npm run server
```

Run the frontend in another terminal:

```bash
npm run dev
```

## Transfer flow

1. Sender starts a session and gets a QR transfer code.
2. Receiver scans the QR code with any camera app, which opens Origin and connects, or enters the code.
3. After WebRTC connection is established, files stream directly between peers.
4. The receiver writes each file to the browser's private storage as it arrives, then confirms it. The sender keeps unconfirmed files queued.
5. Save files from the receiver's list. They are removed from browser storage when cleared, or the next time Origin opens after the tab is closed.

## Notes

- Both devices must use the same signaling server URL.
- A code accepts one receiver at a time. The server refuses others and limits join attempts.
- LAN is attempted first; when direct LAN fails, Origin retries with public STUN-based Internet ICE candidates.
- Some strict NAT/firewall networks still require a TURN relay server for reliable Internet fallback.
- The signaling server relays only session metadata/ICE candidates, never file bytes.
- Origin does not persist transfer history, except the name, date and a reduced preview of the newest photo or video sent and received. Each device keeps its own in local storage and shows it, so you know where to resume. It updates only once a whole batch has arrived.
