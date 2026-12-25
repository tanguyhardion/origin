import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";

// Full-screen picture. Tapping it zooms in on that spot; drag to look around.
export default function PictureViewer({ src, name, onClose }) {
  const dialogRef = useRef(null);
  const scrollRef = useRef(null);
  // The tapped spot, as fractions of the picture, or null when not zoomed.
  const [zoomAt, setZoomAt] = useState(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useLayoutEffect(() => {
    if (!zoomAt) return;
    const area = scrollRef.current;
    area.scrollLeft = zoomAt.x * area.scrollWidth - area.clientWidth / 2;
    area.scrollTop = zoomAt.y * area.scrollHeight - area.clientHeight / 2;
  }, [zoomAt]);

  function toggleZoom(event) {
    if (zoomAt) {
      setZoomAt(null);
      return;
    }
    const box = event.currentTarget.getBoundingClientRect();
    // A keyboard press has no position: zoom on the middle.
    const byPointer = event.detail > 0;
    setZoomAt({
      x: byPointer ? (event.clientX - box.left) / box.width : 0.5,
      y: byPointer ? (event.clientY - box.top) / box.height : 0.5,
      width: box.width * 3,
    });
  }

  return (
    <dialog ref={dialogRef} className="picture-viewer" aria-label={name} onCancel={onClose}>
      <div
        ref={scrollRef}
        className="picture-viewer-area"
        onClick={(event) => event.target === event.currentTarget && onClose()}
      >
        <button
          type="button"
          className={zoomAt ? "picture-viewer-picture zoomed" : "picture-viewer-picture"}
          style={zoomAt ? { width: zoomAt.width } : undefined}
          onClick={toggleZoom}
          aria-label={zoomAt ? "Zoom out" : "Zoom in"}
        >
          <img src={src} alt={name} />
        </button>
      </div>
      <button type="button" className="icon-button picture-viewer-close" onClick={onClose} aria-label="Close">
        <X size={20} />
      </button>
    </dialog>
  );
}
