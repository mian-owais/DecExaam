export type StudentProfile = {
  id: string;
  fullName: string;
  guardianName: string;
  gender: string;
  dob: string;
  nationality: string;
  countryResidence: string;
  provinceState: string;
  city: string;
  address: string;
  idType: "cnic" | "passport" | "national_id" | "other";
  idNumber: string;
  idExpiry: string | null;
  email: string;
  mobile: string;
  altMobile: string | null;
  institution: string;
  educationLevel: string;
  classGrade: string;
  externalStudentId: string | null;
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

export function loginStudent(email: string, password: string): Promise<{ id: string }> {
  return fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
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
