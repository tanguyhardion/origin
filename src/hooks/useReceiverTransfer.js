import { useState, useRef, useEffect, useCallback } from "react";
import { openFileWriter, prepareFileStore } from "../fileStore";
import { P2PTransfer } from "../p2p";
import { parseTransferPayload } from "../transferCode";
import { downloadFilesAsZip, normalizeServerUrl } from "../utils";
import { ensureVideoCreationDate } from "../videoMetadata";
import { useLastPicture } from "./useLastPicture";

export function useReceiverTransfer({ serverUrl, onToast }) {
  const [connectCode, setConnectCode] = useState("");
  const [status, setStatus] = useState("idle");
  const [progress, setProgress] = useState(null);
  const [linkReport, setLinkReport] = useState("");
  const [isZipping, setIsZipping] = useState(false);
  const [received, setReceived] = useState([]);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [lastPicture, rememberPicture] = useLastPicture("origin_last_received");

  const transferRef = useRef(null);
  // Received files by the id the sender gave them.
  const receivedBlobsRef = useRef(new Map());

  const cleanup = useCallback(() => {
    transferRef.current?.destroy();
    transferRef.current = null;
  }, []);

  useEffect(() => {
    prepareFileStore();
    return () => {
      cleanup();
    };
  }, [cleanup]);

  const connectAsReceiver = useCallback(
    (overrideCode) => {
      const codeToUse = overrideCode !== undefined ? overrideCode : connectCode;
      const parsed = parseTransferPayload(codeToUse);
      if (!parsed.code) {
        onToast?.("Enter or scan a transfer code.");
        return;
      }

      cleanup();
      setStatus("connecting");
      setProgress(null);
      setLinkReport("");

      const activeServerUrl = normalizeServerUrl(parsed.serverUrl || serverUrl);

      const transfer = new P2PTransfer({
        code: parsed.code,
        role: "receiver",
        serverUrl: activeServerUrl,
        onStatus: setStatus,
        onError: (message) => onToast?.(message),
        onProgress: setProgress,
        onLinkReport: setLinkReport,
        onNewestPicture: (picture) =>
          rememberPicture(picture, receivedBlobsRef.current.get(picture.id)),
        openWriter: openFileWriter,
        hasFile: (id) => receivedBlobsRef.current.has(id),
        onFile: async (file) => {
          const fileId = crypto.randomUUID();
          const blob = await ensureVideoCreationDate(file.blob, file);
          const fileRecord = {
            id: fileId,
            name: file.name,
            size: file.size,
            type: file.type,
            blob,
            lastModified: file.lastModified,
            receivedAt: new Date(),
            remove: file.remove,
          };
          receivedBlobsRef.current.set(file.id, blob);

          setReceived((current) => [fileRecord, ...current]);
          setSelectedIds((current) => new Set([...current, fileId]));
          onToast?.(`Received "${file.name}" · Ready to download`);
        },
      });

      transfer.connect();
      transferRef.current = transfer;
    },
    [connectCode, serverUrl, cleanup, onToast, rememberPicture]
  );

  const toggleSelectFile = useCallback((id) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelectedIds((current) => {
      if (current.size === received.length) {
        return new Set();
      }
      return new Set(received.map((f) => f.id));
    });
  }, [received]);

  const downloadSelectedZip = useCallback(async () => {
    const selectedFiles = received.filter((f) => selectedIds.has(f.id));
    if (!selectedFiles.length) {
      onToast?.("Select at least one file to download.");
      return;
    }

    setIsZipping(true);
    try {
      await downloadFilesAsZip(selectedFiles, "Origin_Files");
      onToast?.(`Downloaded ${selectedFiles.length} file(s) in ZIP folder.`);
    } catch (err) {
      console.error(err);
      onToast?.("Failed to create ZIP package.");
    } finally {
      setIsZipping(false);
    }
  }, [received, selectedIds, onToast]);

  const clearReceived = useCallback(() => {
    received.forEach((file) => file.remove());
    receivedBlobsRef.current.clear();
    setReceived([]);
    setSelectedIds(new Set());
  }, [received]);

  const cancelReceiving = useCallback(() => transferRef.current?.cancel(), []);

  return {
    connectCode,
    setConnectCode,
    status,
    setStatus,
    progress,
    linkReport,
    isZipping,
    received,
    selectedIds,
    lastPicture,
    connectAsReceiver,
    toggleSelectFile,
    toggleSelectAll,
    downloadSelectedZip,
    clearReceived,
    cancelReceiving,
    cleanup,
  };
}
