import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { fetchCurrentStudent, logoutStudent, type StudentProfile } from "./studentApi";

type StudentAuthValue = {
  student: StudentProfile | null;
  loading: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
};

const StudentAuthContext = createContext<StudentAuthValue | null>(null);

/**
 * A student account (email+password, backed by the new Postgres students
 * table) is a separate identity from both `role.tsx`'s UI-only role choice
 * and the wallet-less per-test roll-number identity in studentIdentity.ts --
 * this just tracks "is someone logged into a student account right now",
 * read once on mount from the httpOnly session cookie via /api/auth/me.
 */
export function StudentAuthProvider({ children }: { children: ReactNode }) {
  const [student, setStudent] = useState<StudentProfile | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = async () => {
    setLoading(true);
    try {
      setStudent(await fetchCurrentStudent());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  const logout = async () => {
    await logoutStudent();
    setStudent(null);
  };

  return (
    <StudentAuthContext.Provider value={{ student, loading, refresh, logout }}>{children}</StudentAuthContext.Provider>
  );
}

export function useStudentAuth(): StudentAuthValue {
  const ctx = useContext(StudentAuthContext);
  if (!ctx) throw new Error("useStudentAuth must be used within a StudentAuthProvider");
  return ctx;
}
