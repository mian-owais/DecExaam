import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

export type Toast = { id: number; message: string; tone: "error" | "success" };

type LogContextValue = {
  entries: string[];
  toasts: Toast[];
  log: (msg: string) => void;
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
    (msg: string) => {
      setEntries((l) => [`${new Date().toLocaleTimeString()}  ${msg}`, ...l].slice(0, 50));

      // Every call site already prefixes failures with "error:" (the
      // established convention throughout this app) -- reuse that instead
      // of a separate tone argument, so existing log(...) call sites get
      // visible feedback with no changes of their own.
      const tone: Toast["tone"] = /^error:/i.test(msg.trim()) ? "error" : "success";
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
