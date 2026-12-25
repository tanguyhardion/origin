import { useRef } from "react";
import { Loader2, Plus, RefreshCcw, Send } from "lucide-react";
import { formatStatusDescription } from "../../constants/status";
import LastPicture from "../common/LastPicture";
import TransferProgress from "../common/TransferProgress";
import TransferCodeBox from "./TransferCodeBox";
import QueueSection from "./QueueSection";

export default function SenderView({
  transferCode,
  status,
  progress,
  linkReport,
  isSending,
  queue,
  totalBytes,
  lastPicture,
  onNewCode,
  onAddFiles,
  onClearQueue,
  onSend,
  onCancel,
}) {
  const fileInputRef = useRef(null);

  return (
    <section className="upload-sheet glass">
      <div className="sheet-head">
        <div>
          <strong>Sender</strong>
          <span className="status-label">
            Status: {formatStatusDescription(status, "sender")}
          </span>
        </div>
        <button
          className="icon-button quiet"
          onClick={onNewCode}
          title="Generate new code"
        >
          <RefreshCcw size={18} />
        </button>
      </div>

      <TransferCodeBox transferCode={transferCode} />

      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={(event) => onAddFiles(event.target.files)}
      />
      <button className="add-button" onClick={() => fileInputRef.current?.click()}>
        <span>
          <Plus size={26} />
        </span>
        Select files
      </button>

      <LastPicture label="Last sent" picture={lastPicture} />

      <QueueSection
        queue={queue}
        totalBytes={totalBytes}
        onClear={onClearQueue}
      />

      {linkReport && <p className="link-report">{linkReport}</p>}

      <TransferProgress progress={progress} onCancel={onCancel} />

      <button
        className="primary-button"
        onClick={onSend}
        disabled={isSending || !["ready", "ready-internet"].includes(status) || queue.length === 0}
      >
        {isSending ? <Loader2 className="spin" size={19} /> : <Send size={19} />}
        {isSending ? `Sending ${progress?.percent ?? 0}%` : "Send files"}
      </button>
    </section>
  );
}
