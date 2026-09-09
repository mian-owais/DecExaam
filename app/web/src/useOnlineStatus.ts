import { useEffect, useState } from "react";

/**
 * `navigator.onLine` + `online`/`offline` events, lightly debounced (~2s)
 * purely to keep a flapping connection from churning a status indicator
 * on every blip. This is a UI-smoothing debounce only -- it is NOT a
 * substitute for the operation mutex in TakeTest.tsx that guards against
 * overlapping flush/submit attempts, since a call already minutes into
 * sendSignedBatch's own multi-minute retry loop (see solana.ts) far
 * outlives any reasonable debounce window.
 */
export function useOnlineStatus(): "online" | "offline" {
  const [status, setStatus] = useState<"online" | "offline">(
    typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "online"
  );

  useEffect(() => {
    let timer: number | null = null;
    const apply = (next: "online" | "offline") => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => setStatus(next), 2000);
    };
    const onOnline = () => apply("online");
    const onOffline = () => apply("offline");
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  return status;
}
