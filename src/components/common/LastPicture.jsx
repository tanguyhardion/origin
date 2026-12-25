import { useState } from "react";
import { History } from "lucide-react";
import PictureViewer from "./PictureViewer";

export default function LastPicture({ label, picture }) {
  const [isOpen, setIsOpen] = useState(false);
  if (!picture) return null;

  const takenAt = new Date(picture.takenAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <div className="last-picture">
      {picture.preview ? (
        <button
          type="button"
          className="last-picture-thumb"
          onClick={() => setIsOpen(true)}
          aria-label={`View ${picture.name}`}
        >
          <img src={picture.preview} alt="" />
        </button>
      ) : (
        <History size={16} />
      )}
      <span>
        {label}: <strong>{takenAt}</strong>
        <br />
        {picture.name}
      </span>
      {isOpen && picture.preview && (
        <PictureViewer src={picture.preview} name={picture.name} onClose={() => setIsOpen(false)} />
      )}
    </div>
  );
}
