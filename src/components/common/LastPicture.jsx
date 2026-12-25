import { History } from "lucide-react";

export default function LastPicture({ label, picture }) {
  if (!picture) return null;

  const takenAt = new Date(picture.takenAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <p className="last-picture">
      <History size={16} />
      <span>
        {label}: <strong>{takenAt}</strong>
        <br />
        {picture.name}
      </span>
    </p>
  );
}
