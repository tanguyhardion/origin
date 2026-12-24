import { useEffect } from "react";

// Keeps the screen on while `active`, where the browser supports it.
export function useWakeLock(active) {
  useEffect(() => {
    if (!active || !navigator.wakeLock) return;

    let lock = null;
    let ended = false;

    // The browser drops the lock when the page is hidden, so ask again on return.
    const acquire = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (ended) next.release();
        else lock = next;
      } catch {
        // Refused, for example in low power mode: the transfer still works.
      }
    };

    acquire();
    document.addEventListener("visibilitychange", acquire);
    return () => {
      ended = true;
      document.removeEventListener("visibilitychange", acquire);
      lock?.release().catch(() => {});
    };
  }, [active]);
}
