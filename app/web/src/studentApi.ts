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
};

async function asJson<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || `request failed (${res.status})`);
  return body as T;
}

export type RegisterInput = Omit<StudentProfile, "id" | "idNumber"> & { idNumber: string; password: string };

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
