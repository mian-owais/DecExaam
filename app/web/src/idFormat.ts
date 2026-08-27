export type IdType = "cnic" | "passport" | "national_id" | "other";

export const ID_TYPE_LABEL: Record<IdType, string> = {
  cnic: "CNIC",
  passport: "Passport",
  national_id: "National ID",
  other: "Government-Issued ID",
};

/** Pakistani CNIC gets its own label everywhere else defaults to a generic one, per the country-driven label rule. */
export function idLabelForCountry(country: string): IdType {
  return country.trim().toLowerCase() === "pakistan" ? "cnic" : "national_id";
}

/**
 * Strips everything but letters/digits and uppercases -- must stay
 * byte-identical to rollNumber.ts's normalizeCnic, since a student's ID
 * captured here is later fed into the exact same on-chain cnic_hash
 * computation when a teacher registers them for a specific test.
 */
export function normalizeId(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export type IdValidation = { valid: boolean; message?: string };

/** Real-time format validation, tailored per ID type -- CNIC gets the exact 13-digit shape, others get a lighter sanity check. */
export function validateIdNumber(idType: IdType, raw: string): IdValidation {
  const normalized = normalizeId(raw);
  if (!normalized) return { valid: false, message: "ID number is required" };

  if (idType === "cnic") {
    if (!/^\d{13}$/.test(normalized)) {
      return { valid: false, message: "CNIC must be 13 digits (e.g. 42101-1234567-1)" };
    }
    return { valid: true };
  }

  if (idType === "passport") {
    if (!/^[A-Z0-9]{6,9}$/.test(normalized)) {
      return { valid: false, message: "Passport number should be 6-9 letters/digits" };
    }
    return { valid: true };
  }

  if (normalized.length < 4 || normalized.length > 20) {
    return { valid: false, message: "ID number should be 4-20 letters/digits" };
  }
  return { valid: true };
}

export function validateEmail(raw: string): IdValidation {
  const email = raw.trim();
  if (!email) return { valid: false, message: "Email is required" };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { valid: false, message: "Enter a valid email address" };
  return { valid: true };
}

/** Optional field -- blank is valid; anything entered still has to look like a real number. */
export function validateMobile(raw: string): IdValidation {
  const digits = raw.replace(/[^\d]/g, "");
  if (!digits) return { valid: true };
  if (digits.length < 7 || digits.length > 15) {
    return { valid: false, message: "Enter a valid mobile number" };
  }
  return { valid: true };
}

export type PasswordStrength = { score: 0 | 1 | 2 | 3 | 4; label: string };

/** Simple, dependency-free heuristic -- length + character-class variety, not a full entropy estimator. */
export function passwordStrength(password: string): PasswordStrength {
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score++;
  if (/\d/.test(password)) score++;
  if (/[^A-Za-z0-9]/.test(password)) score++;
  const clamped = Math.min(4, score) as 0 | 1 | 2 | 3 | 4;
  const labels = ["Very weak", "Weak", "Fair", "Strong", "Very strong"];
  return { score: clamped, label: labels[clamped] };
}

export function validatePassword(raw: string): IdValidation {
  if (raw.length < 8) return { valid: false, message: "Password must be at least 8 characters" };
  return { valid: true };
}
