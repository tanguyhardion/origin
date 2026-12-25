import { useCallback, useState } from "react";
import { addPreview, loadLastPicture, saveLastPicture } from "../lastPicture";
import { createPreview } from "../picturePreview";

export function useLastPicture(key) {
  const [lastPicture, setLastPicture] = useState(() => loadLastPicture(key));

  // Saved right away; the preview follows once it has been drawn from `blob`.
  const rememberPicture = useCallback(
    async (picture, blob) => {
      const last = saveLastPicture(key, picture);
      setLastPicture(last);
      if (!blob || !last || last.preview) return;
      if (last.name !== picture.name || last.takenAt !== picture.takenAt) return;

      const preview = await createPreview(blob, picture.name);
      if (preview) setLastPicture(addPreview(key, last, preview));
    },
    [key]
  );

  return [lastPicture, rememberPicture];
}
