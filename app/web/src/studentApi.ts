export type AccountRole = "candidate" | "editor" | "admin";

export type StudentProfile = {
  id: string;
  fullName: string;
  guardianName: string;
  countryResidence: string;
  idType: "cnic" | "passport" | "national_id" | "other";
  idNumber: string;
  email: string;
  mobile: string;
  institution: string;
  // Candidate|Editor|Admin -- arrives for free: handleMe in
  // api/auth/[action].ts already spreads every non-secret column off the
  // students row, so this needed no backend change beyond the schema
  // column itself. Distinct from role.tsx's unrelated wallet-role Role
  // type -- see that file's own doc comment.
  role: AccountRole;
};

async function asJson<T>(res: Response): Promise<T> {
  // Parsed as text first so an unparseable body can be told apart from a
  // genuinely empty one. The previous `res.json().catch(() => ({}))`
  // collapsed both into `{}` and, on a 200, handed that back as if it
  // were the real payload -- which is not a hypothetical: when an
  // /api/* route is missing (an undeployed function, a rewrite catching
  // it, a CDN error page), the SPA's own index.html comes back with
  // status 200, and every caller then received `{}` typed as whatever it
  // asked for. A caller expecting a list crashed on `.filter`, and
  // fetchCurrentStudent() reported a signed-out visitor as signed in.
  const text = await res.text();
  let body: unknown = undefined;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      // A non-JSON error body is still the best error message available.
      if (!res.ok) throw new Error(`request failed (${res.status})`);
      throw new Error(`unexpected non-JSON response from ${res.url || "the server"} (${res.status})`);
    }
  }
  if (!res.ok) throw new Error((body as { error?: string } | undefined)?.error || `request failed (${res.status})`);
  return body as T;
}

// `role` is deliberately excluded -- registration never sets it (the
// server always creates a new account as "candidate", api/auth/
// [action].ts's handleRegister never reads a role off the request body
// at all), and a client shape that even had the field would invite the
// question of whether it does anything.
export type RegisterInput = Omit<StudentProfile, "id" | "idNumber" | "role"> & { idNumber: string; password: string };

export function registerStudent(input: RegisterInput): Promise<{ id: string }> {
  return fetch("/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    credentials: "include",
  }).then((r) => asJson(r));
}

export function loginStudent(email: string, password: string, remember = true): Promise<{ id: string }> {
  return fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, remember }),
    credentials: "include",
  }).then((r) => asJson(r));
}

export function logoutStudent(): Promise<void> {
  return fetch("/api/auth/logout", { method: "POST", credentials: "include" }).then(() => undefined);
}

export async function fetchCurrentStudent(): Promise<StudentProfile | null> {
  const res = await fetch("/api/auth/me", { credentials: "include" });
  if (res.status === 401) return null;
  return asJson<StudentProfile>(res);
}

export type MyExamCode = { rollNumber: number; code: string };

/**
 * The signed-in student's own exam code for one test.
 *
 * Returns `null` when there isn't one to show -- not registered, not yet
 * approved, or a seat whose code was never issued. All of those are
 * "nothing to display here" to the caller, and the server deliberately
 * does not distinguish not-yours from no-such-test so this cannot be used
 * to probe which tests exist.
 *
 * Only covers students who joined through the self-service flow; a
 * teacher-typed or CSV-imported student has no account and receives their
 * code on the printed slip.
 */
export async function fetchMyExamCode(testPda: string): Promise<MyExamCode | null> {
  const res = await fetch(`/api/students/exam-code?testPda=${encodeURIComponent(testPda)}`, {
    credentials: "include",
  });
  if (!res.ok) return null;
  return (await res.json()) as MyExamCode;
}
