import { useCallback, useState } from "react";
import { loadLastPicture, saveLastPicture } from "../lastPicture";

export function useLastPicture(key) {
  const [lastPicture, setLastPicture] = useState(() => loadLastPicture(key));
  const rememberPicture = useCallback(
    (picture) => setLastPicture(saveLastPicture(key, picture)),
    [key]
  );
  return [lastPicture, rememberPicture];
}
