import { useState, useEffect, useCallback } from "react";

export function useToast(autoDismissMs = 3500) {
  const [toast, setToast] = useState("");

  useEffect(() => {
    if (!toast) return;
    // Give longer messages more reading time.
    const ms = Math.max(autoDismissMs, toast.length * 60);
    const timer = setTimeout(() => {
      setToast("");
    }, ms);
    return () => clearTimeout(timer);
  }, [toast, autoDismissMs]);

  const showToast = useCallback((message) => {
    setToast(message);
  }, []);

  const clearToast = useCallback(() => {
    setToast("");
  }, []);

  return { toast, showToast, clearToast };
}
