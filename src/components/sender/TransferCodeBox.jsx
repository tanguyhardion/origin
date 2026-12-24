import { QRCodeSVG } from "qrcode.react";
import { formatTransferCode, transferLink } from "../../transferCode";

export default function TransferCodeBox({ transferCode }) {
  if (!transferCode) return null;

  return (
    <div className="transfer-code-box">
      <div className="code-display">
        <span>TRANSFER CODE</span>
        <strong>{formatTransferCode(transferCode)}</strong>
      </div>
      <div className="qr-wrap">
        <QRCodeSVG
          value={transferLink(transferCode)}
          size={160}
          bgColor="#FFFFFF"
          fgColor="#000000"
          level="M"
        />
      </div>
      <span className="qr-hint">
        Scan with the other device's camera, or enter the code there.
      </span>
    </div>
  );
}
