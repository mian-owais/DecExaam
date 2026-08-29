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
    } catch (err) {
      // "Who am I" failing is not the same as "nobody is signed in", but
      // it has to resolve to the same UI state -- there is no session we
      // can prove, so the app must behave as though there is none.
      //
      // Caught rather than propagated because every caller awaits this
      // right after a successful login or registration: an unhandled
      // rejection there would surface as an error message on a flow that
      // actually worked. Logged so a backend outage is still diagnosable
      // rather than silently indistinguishable from a signed-out visitor.
      console.error("Could not load the current student session:", err);
      setStudent(null);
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
