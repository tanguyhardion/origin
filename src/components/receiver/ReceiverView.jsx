import { ScanLine } from "lucide-react";
import { formatStatusDescription } from "../../constants/status";
import LastPicture from "../common/LastPicture";
import TransferProgress from "../common/TransferProgress";
import ReceiverInputGroup from "./ReceiverInputGroup";
import ReceivedFilesSection from "./ReceivedFilesSection";

export default function ReceiverView({
  connectCode,
  status,
  progress,
  linkReport,
  received,
  selectedIds,
  isZipping,
  lastPicture,
  onChangeConnectCode,
  onConnect,
  onOpenScanner,
  onToggleSelectFile,
  onToggleSelectAll,
  onDownloadSelectedZip,
  onClearReceived,
  onCancel,
}) {
  return (
    <section className="upload-sheet glass">
      <div className="sheet-head">
        <div>
          <strong>Receiver</strong>
          <span className="status-label">
            Status: {formatStatusDescription(status, "receiver")}
          </span>
        </div>
        <button
          className="scan-qr-btn"
          onClick={onOpenScanner}
          title="Scan QR code from sender screen"
        >
          <ScanLine size={17} />
          <span>Scan QR</span>
        </button>
      </div>

      <ReceiverInputGroup
        connectCode={connectCode}
        status={status}
        onChangeConnectCode={onChangeConnectCode}
        onConnect={onConnect}
        onOpenScanner={onOpenScanner}
      />

      <LastPicture label="Last received" picture={lastPicture} />

      {linkReport && <p className="link-report">{linkReport}</p>}

      <TransferProgress progress={progress} onCancel={onCancel} />

      <ReceivedFilesSection
        received={received}
        selectedIds={selectedIds}
        isZipping={isZipping}
        onToggleSelectFile={onToggleSelectFile}
        onToggleSelectAll={onToggleSelectAll}
        onDownloadSelectedZip={onDownloadSelectedZip}
        onClearReceived={onClearReceived}
      />
    </section>
  );
}
