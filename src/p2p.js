import { normalizeServerUrl } from "./utils.js";

// 64 KB chunks for max DataChannel throughput within standard SCTP packet limits
const CHUNK_SIZE = 64 * 1024;
const MAX_BUFFERED_AMOUNT = 4 * 1024 * 1024; // 4 MB backpressure threshold
const LOW_BUFFER_THRESHOLD = 1024 * 1024; // 1 MB low buffer threshold
const LAN_FALLBACK_TIMEOUT_MS = 12000;
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 10000;

const INTERNET_ICE_SERVERS = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
];

export class P2PTransfer {
  constructor({ code, role, serverUrl, onStatus, onError, onFile, onProgress }) {
    this.code = code;
    this.role = role;
    this.serverUrl = serverUrl;
    this.onStatus = onStatus;
    this.onError = onError;
    this.onFile = onFile;
    this.onProgress = onProgress;
    this.ws = null;
    this.pc = null;
    this.channel = null;
    this.currentInbound = null;
    this.pendingCandidates = [];
    // Identifies one negotiation attempt, so late messages from an older one are ignored.
    this.session = "";
    this.usingInternetFallback = false;
    this.hasAttemptedInternetFallback = false;
    this.lanFallbackTimer = null;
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
      this.sendMessage({ type: "join", role: this.role });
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

    this.pc = new RTCPeerConnection({
      iceServers: useInternetIce ? INTERNET_ICE_SERVERS : [],
    });

    this.pc.onicecandidate = (event) => {
      if (event.candidate) {
        const candidatePayload = event.candidate.toJSON
          ? event.candidate.toJSON()
          : event.candidate;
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
  }

  clearLanFallbackTimer() {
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
    this.currentInbound = null;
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
      this.currentInbound = null;
      this.onStatus?.("channel-closed");
      // Ask the sender for a new link, if it is still around.
      if (this.role === "receiver") {
        this.sendHello();
      }
    };

    const finalizeInbound = () => {
      if (!this.currentInbound) return;
      const { name, size, type, lastModified, chunks } = this.currentInbound;

      const blob = new Blob(chunks, { type: type || "application/octet-stream" });
      this.onFile?.({ name, size, type, lastModified, blob });
      this.onProgress?.({
        direction: "receive",
        fileName: name,
        percent: 100,
      });
      this.currentInbound = null;
    };

    const checkAndFinalize = () => {
      if (!this.currentInbound) return;
      const { size, received, hasEndSignal } = this.currentInbound;

      if (received >= size || hasEndSignal) {
        finalizeInbound();
      }
    };

    this.channel.onmessage = (event) => {
      if (typeof event.data === "string") {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }

        if (message.type === "file-meta") {
          this.currentInbound = {
            name: message.name,
            type: message.mimeType,
            size: message.size,
            lastModified: message.lastModified,
            received: 0,
            chunks: [],
            hasEndSignal: false,
          };
          this.onProgress?.({
            direction: "receive",
            fileName: message.name,
            percent: 0,
          });
        }

        if (message.type === "file-end" && this.currentInbound) {
          this.currentInbound.hasEndSignal = true;
          checkAndFinalize();
        }

        return;
      }

      if (!this.currentInbound) return;

      const handleDataBuffer = (buffer) => {
        if (!this.currentInbound) return;
        this.currentInbound.chunks.push(buffer);
        this.currentInbound.received += buffer.byteLength;

        const percent = this.currentInbound.size
          ? Math.min(100, Math.round((this.currentInbound.received / this.currentInbound.size) * 100))
          : 0;

        this.onProgress?.({
          direction: "receive",
          fileName: this.currentInbound.name,
          percent,
        });

        checkAndFinalize();
      };

      if (event.data instanceof ArrayBuffer) {
        handleDataBuffer(event.data);
      } else if (event.data instanceof Blob) {
        event.data.arrayBuffer().then(handleDataBuffer);
      }
    };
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
      if (this.role !== "sender" || (data.linked && this.isLinked())) return;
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
      data: { hello: true, linked: this.isLinked() },
    });
  }

  assertSending(channel) {
    if (this.destroyed || channel !== this.channel || channel.readyState !== "open") {
      throw new Error("Connection lost during transfer. Your files are still queued.");
    }
  }

  // Resolves once the send buffer is down to `target` bytes; rejects if the channel is lost.
  async waitForBuffer(channel, target) {
    while (channel.bufferedAmount > target) {
      this.assertSending(channel);
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          channel.removeEventListener("bufferedamountlow", done);
          resolve();
        };
        const timer = setTimeout(done, 5);
        channel.addEventListener("bufferedamountlow", done);
      });
    }
    this.assertSending(channel);
  }

  async sendFiles(files) {
    const channel = this.channel;
    if (!channel || channel.readyState !== "open") {
      throw new Error("Peer connection is not ready");
    }

    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    let sentBytes = 0;

    for (const file of files) {
      await this.waitForBuffer(channel, 0);
      channel.send(
        JSON.stringify({
          type: "file-meta",
          name: file.name,
          mimeType: file.type,
          size: file.size,
          lastModified: file.lastModified,
        })
      );

      for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
        if (channel.bufferedAmount >= MAX_BUFFERED_AMOUNT) {
          await this.waitForBuffer(channel, LOW_BUFFER_THRESHOLD);
        }

        const chunk = file.slice(offset, offset + CHUNK_SIZE);
        const data = await chunk.arrayBuffer();

        this.assertSending(channel);
        channel.send(data);
        sentBytes += data.byteLength;
        const percent = totalBytes ? Math.min(100, Math.round((sentBytes / totalBytes) * 100)) : 0;
        this.onProgress?.({ direction: "send", fileName: file.name, percent });
      }

      await this.waitForBuffer(channel, 0);
      channel.send(JSON.stringify({ type: "file-end" }));
      await this.waitForBuffer(channel, 0);
    }
  }

  destroy() {
    this.destroyed = true;
    globalThis.document?.removeEventListener("visibilitychange", this.handleWake);
    this.clearLanFallbackTimer();
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.closePeer();
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      this.ws.close();
    }
    this.pendingCandidates = [];
  }
}
