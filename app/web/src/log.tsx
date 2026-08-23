import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

export type Toast = { id: number; message: string; tone: "error" | "success" | "info" };

type LogContextValue = {
  entries: string[];
  toasts: Toast[];
  log: (msg: string, opts?: { silent?: boolean }) => void;
  dismissToast: (id: number) => void;
};

const LogContext = createContext<LogContextValue | null>(null);

const TOAST_LIFETIME_MS = 4500;

export function LogProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<string[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);

  const dismissToast = useCallback((id: number) => {
    setToasts((ts) => ts.filter((t) => t.id !== id));
  }, []);

  const log = useCallback(
    (msg: string, opts?: { silent?: boolean }) => {
      setEntries((l) => [`${new Date().toLocaleTimeString()}  ${msg}`, ...l].slice(0, 50));

      // `silent` still records to `entries` (so a full history is there if
      // anyone opens the drawer later) but skips the toast -- for routine,
      // high-frequency confirmations (e.g. "saved answer for question N"
      // during a test) that would otherwise interrupt the screen once per
      // action with nothing new to tell the user.
      if (opts?.silent) return;

      // Every call site already prefixes failures with "error:" (the
      // established convention throughout this app) -- reuse that instead
      // of a separate tone argument, so existing log(...) call sites get
      // visible feedback with no changes of their own. "info:" is the same
      // idea for a message that's neither a failure nor a completed
      // success (e.g. "waiting for one more approval").
      const trimmed = msg.trim();
      const tone: Toast["tone"] = /^error:/i.test(trimmed) ? "error" : /^info:/i.test(trimmed) ? "info" : "success";
      const id = nextId.current++;
      setToasts((ts) => [...ts, { id, message: msg, tone }]);
      window.setTimeout(() => dismissToast(id), TOAST_LIFETIME_MS);
    },
    [dismissToast]
  );

  const value = useMemo(() => ({ entries, toasts, log, dismissToast }), [entries, toasts, log, dismissToast]);
  return <LogContext.Provider value={value}>{children}</LogContext.Provider>;
}

export function useLog(): LogContextValue {
  const ctx = useContext(LogContext);
  if (!ctx) throw new Error("useLog must be used within a LogProvider");
  return ctx;
}
