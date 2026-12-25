import { useEffect, useState } from "react";
import { defaultServerUrl } from "./utils";
import { useLocalStorage } from "./hooks/useLocalStorage";
import { useWakeLock } from "./hooks/useWakeLock";
import { codeFromLink, formatTransferCode, parseTransferPayload } from "./transferCode";
import { useToast } from "./hooks/useToast";
import { useSenderTransfer } from "./hooks/useSenderTransfer";
import { useReceiverTransfer } from "./hooks/useReceiverTransfer";
import Header from "./components/common/Header";
import Toast from "./components/common/Toast";
import SenderView from "./components/sender/SenderView";
import ReceiverView from "./components/receiver/ReceiverView";
import QrScannerModal from "./components/qr/QrScannerModal";

export default function App() {
  const [mode, setMode] = useLocalStorage("origin_mode", "sender");
  // Not persisted: a scanned code's server applies to that connection only.
  const [serverUrl] = useState(defaultServerUrl);
  // Code from the link this page was opened with, until it has been used.
  const [linkCode, setLinkCode] = useState(() => codeFromLink(window.location.hash));
  const [isScannerOpen, setIsScannerOpen] = useState(false);

  const { toast, showToast, clearToast } = useToast(3500);

  const sender = useSenderTransfer({
    serverUrl,
    onToast: showToast,
  });

  const receiver = useReceiverTransfer({
    serverUrl,
    onToast: showToast,
  });

  // Switch modes and establish/teardown connections
  useEffect(() => {
    if (mode === "sender") {
      if (linkCode) return;
      receiver.cleanup();
      sender.connectAsSender();
    } else {
      sender.cleanup();
      receiver.setStatus("idle");
    }
  }, [mode]);

  useWakeLock(sender.isSending || receiver.progress !== null);

  // A link can also be opened in a tab that already runs Origin.
  useEffect(() => {
    const readLink = () => setLinkCode(codeFromLink(window.location.hash));
    window.addEventListener("hashchange", readLink);
    return () => window.removeEventListener("hashchange", readLink);
  }, []);

  // Must stay below the mode effect, which resets the receiver when switching.
  useEffect(() => {
    if (!linkCode) return;
    if (mode !== "receiver") {
      setMode("receiver");
      return;
    }
    // Drop the code from the address so a reload doesn't reuse it.
    history.replaceState(null, "", window.location.pathname + window.location.search);
    setLinkCode("");
    receiver.setConnectCode(formatTransferCode(linkCode));
    receiver.connectAsReceiver(linkCode);
  }, [linkCode, mode]);

  function handleQrScan(scannedData) {
    setIsScannerOpen(false);
    const { code } = parseTransferPayload(scannedData);
    if (!code) {
      showToast("That QR code isn't from Origin.");
      return;
    }
    receiver.setConnectCode(formatTransferCode(code));
    showToast("QR code scanned successfully! Connecting...");
    receiver.connectAsReceiver(scannedData);
  }

  return (
    <main className="app-shell">
      <div className="aurora" />
      <section className="phone-stage">
        <Header mode={mode} onModeChange={setMode} />

        {mode === "sender" ? (
          <SenderView
            transferCode={sender.transferCode}
            status={sender.status}
            progress={sender.progress}
            linkReport={sender.linkReport}
            isSending={sender.isSending}
            queue={sender.queue}
            totalBytes={sender.totalBytes}
            lastPicture={sender.lastPicture}
            onNewCode={sender.connectAsSender}
            onAddFiles={sender.addFiles}
            onClearQueue={sender.clearQueue}
            onSend={sender.sendQueuedFiles}
            onCancel={sender.cancelSending}
          />
        ) : (
          <ReceiverView
            connectCode={receiver.connectCode}
            status={receiver.status}
            progress={receiver.progress}
            linkReport={receiver.linkReport}
            received={receiver.received}
            selectedIds={receiver.selectedIds}
            isZipping={receiver.isZipping}
            lastPicture={receiver.lastPicture}
            onChangeConnectCode={receiver.setConnectCode}
            onConnect={receiver.connectAsReceiver}
            onOpenScanner={() => setIsScannerOpen(true)}
            onToggleSelectFile={receiver.toggleSelectFile}
            onToggleSelectAll={receiver.toggleSelectAll}
            onDownloadSelectedZip={receiver.downloadSelectedZip}
            onClearReceived={receiver.clearReceived}
            onCancel={receiver.cancelReceiving}
          />
        )}
      </section>

      <QrScannerModal
        isOpen={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onScan={handleQrScan}
      />

      <Toast toast={toast} onDismiss={clearToast} />
    </main>
  );
}
