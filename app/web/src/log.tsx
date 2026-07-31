import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

type LogContextValue = {
  entries: string[];
  log: (msg: string) => void;
};

const LogContext = createContext<LogContextValue | null>(null);

export function LogProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<string[]>([]);

  const log = useCallback((msg: string) => {
    setEntries((l) => [`${new Date().toLocaleTimeString()}  ${msg}`, ...l].slice(0, 50));
  }, []);

  const value = useMemo(() => ({ entries, log }), [entries, log]);
  return <LogContext.Provider value={value}>{children}</LogContext.Provider>;
}

export function useLog(): LogContextValue {
  const ctx = useContext(LogContext);
  if (!ctx) throw new Error("useLog must be used within a LogProvider");
  return ctx;
}
