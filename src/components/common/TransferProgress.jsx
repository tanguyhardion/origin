import { X } from "lucide-react";
import { formatBytes, formatDuration } from "../../utils";

export default function TransferProgress({ progress, onCancel }) {
  if (!progress) return null;

  const { percent, bytes, totalBytes, filesDone, fileCount, speed, secondsLeft } = progress;

  return (
    <div className="transfer-progress">
      <div
        className="total-bar"
        role="progressbar"
        aria-label="Transfer progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <span style={{ width: `${percent}%` }} />
      </div>
      <div className="transfer-progress-row">
        <div className="transfer-progress-stats">
          <span>
            {filesDone} of {fileCount} {fileCount === 1 ? "file" : "files"} · {formatBytes(bytes)} of{" "}
            {formatBytes(totalBytes)}
          </span>
          <span>
            {secondsLeft === null
              ? "Estimating time left..."
              : `${formatBytes(speed)}/s · ${formatDuration(secondsLeft)} left`}
          </span>
        </div>
        <button type="button" className="bulk-button" onClick={onCancel}>
          <X size={16} /> Cancel
        </button>
      </div>
    </div>
  );
}
