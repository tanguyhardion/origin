import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { P2PTransfer } from "../p2p";
import { generateTransferCode } from "../transferCode";
import { normalizeServerUrl } from "../utils";
import { looksLikeFreshExport } from "../videoMetadata";
import { useLastPicture } from "./useLastPicture";

export function useSenderTransfer({ serverUrl, onToast }) {
  const [transferCode, setTransferCode] = useState("");
  const [status, setStatus] = useState("idle");
  const [progress, setProgress] = useState(null);
  const [linkReport, setLinkReport] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [queue, setQueue] = useState([]);
  const [lastPicture, rememberPicture] = useLastPicture("origin_last_sent");

  const transferRef = useRef(null);

  const totalBytes = useMemo(
    () => queue.reduce((sum, entry) => sum + entry.file.size, 0),
    [queue]
  );

  const cleanup = useCallback(() => {
    transferRef.current?.destroy();
    transferRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      cleanup();
    };
  }, [cleanup]);

  const clearQueue = useCallback(() => {
    setQueue((current) => {
      current.forEach((entry) => URL.revokeObjectURL(entry.previewUrl));
      return [];
    });
  }, []);

  const addFiles = useCallback(
    (files) => {
      const next = Array.from(files || []);

      if (!next.length) {
        onToast?.("Select files to transfer.");
        return;
      }

      setQueue((current) => [
        ...current,
        ...next.map((file) => ({
          id: crypto.randomUUID(),
          file,
          pickedAt: Date.now(),
          previewUrl: URL.createObjectURL(file),
        })),
      ]);

      Promise.all(next.map((file) => looksLikeFreshExport(file))).then((flags) => {
        if (flags.some(Boolean)) {
          onToast?.(
            "This video looks like a converted copy, so its original date and location may be lost. " +
              "On iPhone, open it in Photos → Share → Save to Files, then add it here with Browse."
          );
        }
      });
    },
    [onToast]
  );

  const connectAsSender = useCallback(() => {
    cleanup();
    const code = generateTransferCode();
    setTransferCode(code);
    setStatus("waiting-for-receiver");
    setProgress(null);
    setLinkReport("");

    const activeServerUrl = normalizeServerUrl(serverUrl);

    const transfer = new P2PTransfer({
      code,
      role: "sender",
      serverUrl: activeServerUrl,
      onStatus: setStatus,
      onError: (message) => onToast?.(message),
      onProgress: setProgress,
      onLinkReport: setLinkReport,
      onNewestPicture: rememberPicture,
      onConfirmed: (id) =>
        setQueue((current) => {
          const entry = current.find((item) => item.id === id);
          if (entry) URL.revokeObjectURL(entry.previewUrl);
          return current.filter((item) => item.id !== id);
        }),
    });

    transfer.connect();
    transferRef.current = transfer;
  }, [serverUrl, cleanup, onToast, rememberPicture]);

  const sendQueuedFiles = useCallback(async () => {
    const transfer = transferRef.current;
    if (!transfer) {
      onToast?.("Start a sender session first.");
      return;
    }
    if (!queue.length) {
      onToast?.("No files queued.");
      return;
    }

    setIsSending(true);
    try {
      // Each file leaves the queue once the receiver confirms it.
      await transfer.sendFiles(queue);
      onToast?.("Transfer complete. The receiver has every file.");
    } catch (error) {
      onToast?.(error.message || "Transfer failed.");
    } finally {
      setIsSending(false);
    }
  }, [queue, onToast]);

  const cancelSending = useCallback(() => transferRef.current?.cancel(), []);

  return {
    transferCode,
    status,
    progress,
    linkReport,
    isSending,
    queue,
    totalBytes,
    lastPicture,
    connectAsSender,
    addFiles,
    clearQueue,
    sendQueuedFiles,
    cancelSending,
    cleanup,
  };
}
