import { readCaptureDate } from "./captureDate.js";
import { memoryWriter } from "./fileStore.js";
import { newerPicture } from "./lastPicture.js";
import { countChecks, formatLanReport } from "./linkReport.js";
import { ProgressMeter } from "./progressMeter.js";
import { normalizeServerUrl } from "./utils.js";

// 64 KB chunks for max DataChannel throughput within standard SCTP packet limits
const CHUNK_SIZE = 64 * 1024;
const MAX_BUFFERED_AMOUNT = 4 * 1024 * 1024; // 4 MB backpressure threshold
const LOW_BUFFER_THRESHOLD = 1024 * 1024; // 1 MB low buffer threshold
// Most data that may be in flight before the receiver has stored it, so a slow
// disk can't make unsaved data pile up in the receiver's memory.
const MAX_UNSTORED_BYTES = 16 * 1024 * 1024;
const STORED_REPORT_BYTES = 1024 * 1024;
const LAN_FALLBACK_TIMEOUT_MS = 12000;
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 10000;

const INTERNET_ICE_SERVERS = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
];

// Lets the server tell this tab reconnecting apart from another device joining.
function getClientId() {
  try {
    const id = sessionStorage.getItem("origin_client_id") || crypto.randomUUID();
    sessionStorage.setItem("origin_client_id", id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}
const clientId = getClientId();

export class P2PTransfer {
  constructor({
    code,
    role,
    serverUrl,
    onStatus,
    onError,
    onFile,
    onProgress,
    onConfirmed,
    onNewestPicture,
    onLinkReport,
    hasFile = () => false,
    openWriter = memoryWriter,
  }) {
    this.code = code;
    this.role = role;
    this.serverUrl = serverUrl;
    this.onStatus = onStatus;
    this.onError = onError;
    this.onFile = onFile;
    this.onProgress = onProgress;
    this.onConfirmed = onConfirmed;
    this.onNewestPicture = onNewestPicture;
    this.onLinkReport = onLinkReport;
    this.hasFile = hasFile;
    this.openWriter = openWriter;
    this.ws = null;
    this.pc = null;
    this.channel = null;
    this.currentInbound = null;
    this.batch = null;
    this.ignoringBatch = false;
    this.storedSinceReport = 0;
    this.outbound = null;
    // Newest picture confirmed since a batch last completed.
    this.newestPicture = null;
    this.unstoredBytes = 0;
    this.peerConfirms = false;
    this.wakeSender = null;
    this.pendingCandidates = [];
    // Identifies one negotiation attempt, so late messages from an older one are ignored.
    this.session = "";
    this.usingInternetFallback = false;
    this.hasAttemptedInternetFallback = false;
    this.lanFallbackTimer = null;
    this.checksTimer = null;
    // What the current attempt had to work with, to explain a LAN failure.
    this.attempt = { local: [], remote: [], checks: null };
    this.reconnectTimer = null;
    this.reconnectDelay = RECONNECT_MIN_MS;
    this.reportedSocketError = false;
    this.destroyed = false;
    this.handleWake = this.handleWake.bind(this);
  }

  connect() {
    globalThis.document?.addEventListener("visibilitychange", this.handleWake);
    this.openSocket();
  }

  isLinked() {
    return this.channel?.readyState === "open";
  }

  reportReady() {
    this.onStatus?.(this.usingInternetFallback ? "ready-internet" : "ready");
  }

  openSocket() {
    const targetUrl = normalizeServerUrl(this.serverUrl);
    const isHttps = typeof window !== "undefined" && window.location.protocol === "https:";

    try {
      this.ws = new WebSocket(targetUrl);
    } catch (err) {
      let msg = err.message || "Failed to create WebSocket connection.";
      if (isHttps) {
        msg = "HTTPS pages require secure WebSockets (wss://). Insecure connection blocked by browser.";
      }
      this.onError?.(msg);
      this.onStatus?.("disconnected");
      return;
    }

    this.ws.onopen = () => {
      this.reconnectDelay = RECONNECT_MIN_MS;
      this.reportedSocketError = false;
      if (this.isLinked()) {
        this.reportReady();
      } else {
        this.onStatus?.(this.role === "sender" ? "waiting-for-receiver" : "connecting");
      }
      this.sendMessage({ type: "join", role: this.role, clientId });
    };

    this.ws.onmessage = async (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }

      // The receiver says whether it still has a working link, and the sender
      // decides from that whether a new negotiation is needed.
      if (message.type === "peer-ready" && this.role === "receiver") {
        this.sendHello();
      }

      if (message.type === "fallback-internet") {
        await this.switchToInternetFallback("peer");
      }

      if (message.type === "signal") {
        await this.handleSignal(message.data);
      }

      if (message.type === "error" && message.fatal) {
        this.handleRefusal(message.message);
        return;
      }

      if (message.type === "error") {
        if (message.message === "Peer disconnected") {
          // Only the other side's signaling socket dropped: the direct link may be fine.
          if (this.isLinked()) return;
          this.clearLanFallbackTimer();
          this.onStatus?.(this.role === "sender" ? "waiting-for-receiver" : "disconnected");
        }
        this.onError?.(message.message || "Signaling error");
      }
    };

    this.ws.onerror = () => {
      if (this.reportedSocketError || this.isLinked()) return;
      this.reportedSocketError = true;
      const msg = isHttps
        ? `Could not connect to signaling server at "${targetUrl}". HTTPS requires a WSS signaling server.`
        : `Could not reach signaling server at "${targetUrl}". Ensure the signaling server is running (npm run server).`;
      this.onError?.(msg);
    };

    this.ws.onclose = () => {
      this.clearLanFallbackTimer();
      if (!this.isLinked()) {
        this.onStatus?.("reconnecting");
      }
      this.scheduleReconnect();
    };
  }

  // The server won't let this device join, so retrying is pointless. An open
  // direct link doesn't need the server and carries on.
  handleRefusal(reason) {
    this.closeSocket();
    this.clearLanFallbackTimer();
    this.onError?.(reason);
    if (!this.isLinked()) {
      this.closePeer();
      this.onStatus?.("failed");
    }
  }

  closeSocket() {
    if (!this.ws) return;
    this.ws.onopen = null;
    this.ws.onmessage = null;
    this.ws.onerror = null;
    this.ws.onclose = null;
    this.ws.close();
    this.ws = null;
  }

  scheduleReconnect() {
    if (this.destroyed || this.reconnectTimer) return;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, this.reconnectDelay);
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_MS);
  }

  // Coming back to the app: retry now instead of waiting out the backoff.
  handleWake() {
    if (document.visibilityState !== "visible" || !this.reconnectTimer) return;

    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.openSocket();
  }

  setupPeer({ useInternetIce, session }) {
    this.closePeer();
    this.session = session;
    this.usingInternetFallback = useInternetIce;
    this.attempt = { local: [], remote: [], checks: null };
    if (!useInternetIce) this.onLinkReport?.("");

    this.pc = new RTCPeerConnection({
      iceServers: useInternetIce ? INTERNET_ICE_SERVERS : [],
    });

    this.pc.onicecandidate = (event) => {
      if (event.candidate) {
        const candidatePayload = event.candidate.toJSON
          ? event.candidate.toJSON()
          : event.candidate;
        this.attempt.local.push(candidatePayload.candidate);
        this.sendSignal({ candidate: candidatePayload });
      }
    };

    this.pc.oniceconnectionstatechange = () => {
      const state = this.pc?.iceConnectionState;
      if (state === "connected" || state === "completed") {
        this.clearLanFallbackTimer();
        if (this.isLinked()) {
          this.reportReady();
        } else {
          this.onStatus?.(this.usingInternetFallback ? "connected-internet" : "connected");
        }
      } else if (state === "failed") {
        if (!this.usingInternetFallback) {
          this.switchToInternetFallback("ice-failed");
          return;
        }
        this.onError?.(
          "Connection failed over Internet path. A TURN relay may be required for strict NAT/firewall networks."
        );
        this.onStatus?.("failed");
      } else if (state === "disconnected") {
        this.onStatus?.("disconnected");
      }
    };

    this.pc.onconnectionstatechange = () => {
      const state = this.pc?.connectionState;
      if (state === "connected") {
        this.clearLanFallbackTimer();
        if (this.isLinked()) {
          this.reportReady();
        } else {
          this.onStatus?.(this.usingInternetFallback ? "connected-internet" : "connected");
        }
      } else if (state === "failed") {
        if (!this.usingInternetFallback) {
          this.switchToInternetFallback("pc-failed");
          return;
        }
        this.onStatus?.("failed");
      } else if (state === "disconnected") {
        this.onStatus?.("disconnected");
      }
    };

    if (this.role === "sender") {
      this.channel = this.pc.createDataChannel("origin-transfer", { ordered: true });
      this.bindChannel();
    } else {
      this.pc.ondatachannel = (event) => {
        this.channel = event.channel;
        this.bindChannel();
      };
    }
  }

  // Sender only: start a fresh negotiation.
  async negotiate({ useInternetIce }) {
    this.setupPeer({ useInternetIce, session: crypto.randomUUID() });
    this.onStatus?.(useInternetIce ? "connecting-internet" : "connecting");
    if (!useInternetIce) {
      this.armLanFallbackTimer();
    }
    await this.createOffer();
  }

  armLanFallbackTimer() {
    this.clearLanFallbackTimer();
    if (this.usingInternetFallback) return;

    this.lanFallbackTimer = setTimeout(() => {
      this.switchToInternetFallback("timeout");
    }, LAN_FALLBACK_TIMEOUT_MS);

    // Sampled as it goes: the stats are gone once the connection is replaced.
    const { pc, attempt } = this;
    this.checksTimer = setInterval(async () => {
      try {
        attempt.checks = await countChecks(pc);
      } catch {
        // Closed meanwhile: keep the last sample.
      }
    }, 1000);
  }

  clearLanFallbackTimer() {
    clearInterval(this.checksTimer);
    this.checksTimer = null;
    if (this.lanFallbackTimer) {
      clearTimeout(this.lanFallbackTimer);
      this.lanFallbackTimer = null;
    }
  }

  closePeer() {
    // Detach first: close events fire later and must not overwrite newer state.
    if (this.channel) {
      this.channel.onopen = null;
      this.channel.onclose = null;
      this.channel.onmessage = null;
    }
    if (this.pc) {
      this.pc.onicecandidate = null;
      this.pc.oniceconnectionstatechange = null;
      this.pc.onconnectionstatechange = null;
      this.pc.ondatachannel = null;
    }
    try {
      this.channel?.close();
    } catch {
      // no-op
    }
    try {
      this.pc?.close();
    } catch {
      // no-op
    }
    this.channel = null;
    this.pc = null;
    this.dropInbound();
    this.endBatch();
    this.storedSinceReport = 0;
    this.unstoredBytes = 0;
  }

  async switchToInternetFallback(trigger) {
    if (this.usingInternetFallback || this.hasAttemptedInternetFallback) return;

    this.hasAttemptedInternetFallback = true;
    this.clearLanFallbackTimer();

    if (trigger !== "peer") {
      this.sendMessage({ type: "fallback-internet", role: this.role });
    }

    this.onError?.("Direct LAN path unavailable. Retrying over Internet route...");
    this.onStatus?.("retrying-internet");
    this.onLinkReport?.(formatLanReport(this.attempt));

    // The receiver rebuilds its side when the new offer arrives.
    if (this.role === "sender") {
      await this.negotiate({ useInternetIce: true });
    }
  }

  bindChannel() {
    if (!this.channel) return;

    this.channel.binaryType = "arraybuffer";
    this.channel.bufferedAmountLowThreshold = LOW_BUFFER_THRESHOLD;

    this.channel.onopen = () => {
      this.clearLanFallbackTimer();
      this.reportReady();
    };

    this.channel.onclose = () => {
      this.dropInbound();
      this.endBatch();
      this.onStatus?.("channel-closed");
      // Ask the sender for a new link, if it is still around.
      if (this.role === "receiver") {
        this.sendHello();
      }
    };

    const channel = this.channel;
    channel.onmessage = ({ data }) => {
      if (typeof data !== "string") {
        this.receiveChunk(channel, data);
        return;
      }

      let message;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }

      if (message.type === "batch-start") this.startBatch(message);
      if (message.type === "batch-end") {
        this.dropInbound();
        this.endBatch();
        if (message.cancelled) this.onError?.("The sender cancelled the transfer.");
        if (message.newestPicture) this.onNewestPicture?.(message.newestPicture);
      }
      if (message.type === "cancel" && this.outbound) {
        this.stopSending("The receiver cancelled. Files that didn't arrive are still queued.");
      }
      if (message.type === "file-meta") this.startInbound(channel, message);
      if (message.type === "file-end") this.finishInbound(channel);
      if (["stored", "file-ack", "file-error"].includes(message.type)) {
        this.handleReceipt(message);
      }
    };
  }

  // --- Receiving ---

  sendControl(channel, message) {
    if (channel.readyState !== "open") return;
    channel.send(JSON.stringify(message));
  }

  startBatch({ files, bytes }) {
    this.ignoringBatch = false;
    this.batch = {
      bytes: 0,
      filesDone: 0,
      meter: new ProgressMeter({ totalBytes: bytes, fileCount: files, onProgress: this.onProgress }),
    };
    this.advanceBatch(0, 0);
  }

  advanceBatch(bytes, files) {
    if (!this.batch) return;
    this.batch.bytes += bytes;
    this.batch.filesDone += files;
    this.batch.meter.update(this.batch.bytes, this.batch.filesDone);
  }

  endBatch() {
    this.ignoringBatch = false;
    if (!this.batch) return;
    this.batch = null;
    this.onProgress?.(null);
  }

  // Discards a partly received file.
  dropInbound() {
    this.currentInbound?.writer.abort().catch(() => {});
    this.currentInbound = null;
  }

  startInbound(channel, { id, name, mimeType, size, lastModified }) {
    this.dropInbound();
    // Cancelled here, but the sender hasn't heard yet.
    if (this.ignoringBatch) return;

    // Already saved, but the connection dropped before the sender heard about it.
    if (this.hasFile(id)) {
      this.sendControl(channel, { type: "file-ack", id });
      this.advanceBatch(size, 1);
      return;
    }

    this.currentInbound = {
      id,
      name,
      type: mimeType,
      size,
      lastModified,
      failed: false,
      writer: this.openWriter(),
    };
  }

  async receiveChunk(channel, buffer) {
    const inbound = this.currentInbound;
    const { byteLength } = buffer;

    if (inbound) {
      this.advanceBatch(byteLength, 0);
      try {
        await inbound.writer.write(buffer);
      } catch (err) {
        this.failInbound(channel, inbound, err);
      }
    }

    // Discarded data counts too: it no longer takes up memory here.
    if (channel !== this.channel) return;
    this.storedSinceReport += byteLength;
    if (this.storedSinceReport >= STORED_REPORT_BYTES) {
      this.sendControl(channel, { type: "stored", bytes: this.storedSinceReport });
      this.storedSinceReport = 0;
    }
  }

  async finishInbound(channel) {
    const inbound = this.currentInbound;
    if (!inbound) return;
    this.currentInbound = null;

    const { id, name, size, type, lastModified, writer } = inbound;
    try {
      const { blob, remove } = await writer.close(type || "application/octet-stream");
      if (blob.size !== size) throw new Error("the file is incomplete");
      await this.onFile?.({ id, name, size, type, lastModified, blob, remove });
      if (channel === this.channel) this.advanceBatch(0, 1);
      this.sendControl(channel, { type: "file-ack", id });
    } catch (err) {
      this.failInbound(channel, inbound, err);
    }
  }

  failInbound(channel, inbound, err) {
    // Writes of a dropped file fail too; only a live one is worth reporting.
    if (inbound.failed || channel !== this.channel) return;
    inbound.failed = true;
    if (this.currentInbound === inbound) this.currentInbound = null;
    inbound.writer.abort().catch(() => {});

    const reason =
      err?.name === "QuotaExceededError"
        ? "not enough free storage"
        : err?.message || "unknown error";
    this.onError?.(`Could not save "${inbound.name}": ${reason}.`);
    this.sendControl(channel, { type: "file-error", id: inbound.id, reason });
  }

  async createOffer() {
    const pc = this.pc;
    if (!pc) return;

    try {
      const offer = await pc.createOffer();
      if (pc !== this.pc) return;
      await pc.setLocalDescription(offer);
      if (pc !== this.pc) return;
      this.sendSignal({ sdp: pc.localDescription, internet: this.usingInternetFallback });
    } catch (err) {
      if (pc !== this.pc) return;
      this.onError?.(err.message || "Failed to create offer");
    }
  }

  async handleSignal(data) {
    if (!data) return;

    if (data.hello) {
      if (this.role !== "sender") return;
      this.peerConfirms = Boolean(data.confirms);
      if (data.linked && this.isLinked()) return;
      this.hasAttemptedInternetFallback = false;
      await this.negotiate({ useInternetIce: false });
      return;
    }

    if (this.role === "receiver" && data.sdp?.type === "offer") {
      this.hasAttemptedInternetFallback = Boolean(data.internet);
      this.setupPeer({ useInternetIce: Boolean(data.internet), session: data.session });
      this.onStatus?.(data.internet ? "connecting-internet" : "connecting");
    }

    if (data.candidate) {
      // Candidates can arrive before the description they belong to.
      if (data.session !== this.session || !this.pc?.remoteDescription?.type) {
        this.pendingCandidates.push(data);
      } else {
        await this.addCandidate(data.candidate);
      }
    }

    const pc = this.pc;
    if (!data.sdp || !pc || data.session !== this.session) return;

    try {
      const remoteDescription = new RTCSessionDescription(data.sdp);
      await pc.setRemoteDescription(remoteDescription);
      if (pc !== this.pc) return;

      if (remoteDescription.type === "offer" && !this.usingInternetFallback) {
        this.armLanFallbackTimer();
      }

      const queued = this.pendingCandidates.filter((entry) => entry.session === data.session);
      this.pendingCandidates = [];
      for (const entry of queued) {
        await this.addCandidate(entry.candidate);
      }
      if (pc !== this.pc) return;

      if (remoteDescription.type === "offer") {
        const answer = await pc.createAnswer();
        if (pc !== this.pc) return;
        await pc.setLocalDescription(answer);
        if (pc !== this.pc) return;
        this.sendSignal({ sdp: pc.localDescription });
      }
    } catch (err) {
      if (pc !== this.pc) return;
      this.onError?.(err.message || "SDP signaling error");
    }
  }

  async addCandidate(candidate) {
    this.attempt.remote.push(candidate.candidate);
    try {
      await this.pc?.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (e) {
      console.warn("Could not add ICE candidate:", e);
    }
  }

  sendMessage(message) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ ...message, code: this.code }));
  }

  sendSignal(data) {
    this.sendMessage({
      type: "signal",
      role: this.role,
      data: { ...data, session: this.session },
    });
  }

  sendHello() {
    this.sendMessage({
      type: "signal",
      role: this.role,
      data: { hello: true, linked: this.isLinked(), confirms: true },
    });
  }

  // --- Sending ---

  handleReceipt(message) {
    if (message.type === "stored") {
      this.unstoredBytes -= message.bytes;
    }

    const file = this.outbound?.files.get(message.id);
    if (message.type === "file-ack" && file && !file.confirmed) {
      file.confirmed = true;
      this.outbound.confirmedBytes += file.size;
      if (file.takenAt !== null) {
        const { name, takenAt, source } = file;
        const picture = { id: message.id, name, takenAt, source };
        this.newestPicture = newerPicture(this.newestPicture, picture);
      }
      this.onConfirmed?.(message.id);
    }
    if (message.type === "file-error" && file) {
      this.outbound.error = new Error(
        `The receiver could not save "${file.name}": ${message.reason}.`
      );
    }

    this.reportSendProgress();
    this.wakeSender?.();
  }

  stopSending(reason) {
    this.outbound.error ??= new Error(reason);
    this.wakeSender?.();
  }

  // Stops the running transfer on both sides; confirmed files are kept.
  cancel() {
    if (this.outbound) {
      this.outbound.cancelled = true;
      this.stopSending("Transfer cancelled. Files that didn't arrive are still queued.");
    } else if (this.batch) {
      this.dropInbound();
      this.endBatch();
      this.ignoringBatch = true;
      this.sendControl(this.channel, { type: "cancel" });
      this.onError?.("Transfer cancelled.");
    }
  }

  // Counts what the receiver has stored, not what has merely left this device.
  reportSendProgress() {
    if (!this.outbound) return;
    const { files, meter, sentBytes, confirmedBytes } = this.outbound;
    const stored = Math.max(confirmedBytes, sentBytes - this.unstoredBytes, 0);
    meter.update(stored, [...files.values()].filter((file) => file.confirmed).length);
  }

  assertSending(channel) {
    if (this.destroyed || channel !== this.channel || channel.readyState !== "open") {
      throw new Error("Connection lost. Files that didn't arrive are still queued.");
    }
    if (this.outbound?.error) throw this.outbound.error;
  }

  // Resolves once `isDone` holds; rejects if the channel is lost or a file fails.
  async waitUntil(channel, isDone) {
    this.assertSending(channel);
    while (!isDone()) {
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          channel.removeEventListener("bufferedamountlow", done);
          this.wakeSender = null;
          resolve();
        };
        // The timer only catches a lost channel, which wakes nothing.
        const timer = setTimeout(done, 50);
        channel.addEventListener("bufferedamountlow", done);
        this.wakeSender = done;
      });
      this.assertSending(channel);
    }
  }

  // Sends `[{ id, file, pickedAt }]` and resolves once the receiver has saved every file.
  async sendFiles(entries) {
    const channel = this.channel;
    if (!channel || channel.readyState !== "open") {
      throw new Error("Peer connection is not ready");
    }
    if (!this.peerConfirms) {
      throw new Error("The other device runs an older version of Origin. Reload it there and reconnect.");
    }

    const totalBytes = entries.reduce((sum, { file }) => sum + file.size, 0);
    const outbound = {
      files: new Map(
        entries.map(({ id, file }) => [
          id,
          { name: file.name, size: file.size, source: file, takenAt: null, confirmed: false },
        ])
      ),
      meter: new ProgressMeter({
        totalBytes,
        fileCount: entries.length,
        onProgress: this.onProgress,
      }),
      sentBytes: 0,
      confirmedBytes: 0,
      cancelled: false,
      error: null,
    };
    this.outbound = outbound;
    this.reportSendProgress();
    let newestPicture = null;

    try {
      this.sendControl(channel, { type: "batch-start", files: entries.length, bytes: totalBytes });
      for (const { id, file, pickedAt } of entries) {
        outbound.files.get(id).takenAt = await readCaptureDate(file, pickedAt);
        this.assertSending(channel);
        channel.send(
          JSON.stringify({
            type: "file-meta",
            id,
            name: file.name,
            mimeType: file.type,
            size: file.size,
            lastModified: file.lastModified,
          })
        );

        for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
          // The receiver already had it from an earlier attempt.
          if (outbound.files.get(id).confirmed) {
            outbound.sentBytes += file.size - offset;
            break;
          }

          if (channel.bufferedAmount >= MAX_BUFFERED_AMOUNT) {
            await this.waitUntil(channel, () => channel.bufferedAmount <= LOW_BUFFER_THRESHOLD);
          }
          if (this.unstoredBytes >= MAX_UNSTORED_BYTES) {
            await this.waitUntil(channel, () => this.unstoredBytes < MAX_UNSTORED_BYTES);
          }

          const data = await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer();

          this.assertSending(channel);
          channel.send(data);
          outbound.sentBytes += data.byteLength;
          this.unstoredBytes += data.byteLength;
        }

        channel.send(JSON.stringify({ type: "file-end", id }));
      }

      await this.waitUntil(channel, () =>
        [...outbound.files.values()].every((file) => file.confirmed)
      );

      // Reported only now: after a partial transfer, older pictures may be missing.
      if (this.newestPicture) {
        const { source, ...picture } = this.newestPicture;
        this.newestPicture = null;
        newestPicture = picture;
        this.onNewestPicture?.(picture, source);
      }
    } finally {
      this.sendControl(channel, {
        type: "batch-end",
        cancelled: outbound.cancelled,
        newestPicture,
      });
      this.outbound = null;
      this.onProgress?.(null);
    }
  }

  destroy() {
    this.destroyed = true;
    globalThis.document?.removeEventListener("visibilitychange", this.handleWake);
    this.clearLanFallbackTimer();
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.closePeer();
    this.closeSocket();
    this.pendingCandidates = [];
  }
}
