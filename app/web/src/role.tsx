import { createContext, useContext, useState, type ReactNode } from "react";

export type Role = "creator" | "taker";

const STORAGE_KEY = "decexam:role";

function loadStoredRole(): Role | null {
  const stored = localStorage.getItem(STORAGE_KEY);
  return stored === "creator" || stored === "taker" ? stored : null;
}

type RoleContextValue = {
  role: Role | null;
  setRole: (role: Role | null) => void;
};

const RoleContext = createContext<RoleContextValue | null>(null);

/**
 * There's no real account system here -- a "role" is just a UI-level
 * choice remembered in localStorage, not an authenticated identity.
 * Access control built on it (see RequireRole/RequireCreator in App.tsx)
 * keeps a student from stumbling into authority-only pages by accident,
 * not from a determined user editing localStorage directly. The actual
 * security boundary is on-chain (has_one = authority checks in the
 * program), same as before this existed.
 */
export function RoleProvider({ children }: { children: ReactNode }) {
  const [role, setRoleState] = useState<Role | null>(loadStoredRole);

  const setRole = (next: Role | null) => {
    setRoleState(next);
    if (next) localStorage.setItem(STORAGE_KEY, next);
    else localStorage.removeItem(STORAGE_KEY);
  };

  return <RoleContext.Provider value={{ role, setRole }}>{children}</RoleContext.Provider>;
}

export function useRole(): RoleContextValue {
  const ctx = useContext(RoleContext);
  if (!ctx) throw new Error("useRole must be used within a RoleProvider");
  return ctx;
}
