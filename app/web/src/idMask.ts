import type { IdType } from "./idFormat.js";

/**
 * Masks an ID number for any list/table view -- e.g. "3520212345671" (CNIC,
 * normalized) -> "35202-*******-1", or a shorter passport/national ID ->
 * first 2 + last 2 characters visible, everything else starred. Never used
 * to decide anything, purely a display transform.
 */
export function maskId(idNumber: string, idType: IdType): string {
  const normalized = idNumber.replace(/[^A-Za-z0-9]/g, "");
  if (normalized.length < 5) return "*".repeat(normalized.length);

  if (idType === "cnic" && normalized.length === 13) {
    return `${normalized.slice(0, 5)}-${"*".repeat(7)}-${normalized.slice(-1)}`;
  }

  const visible = 2;
  const middle = normalized.length - visible * 2;
  return `${normalized.slice(0, visible)}${"*".repeat(Math.max(middle, 0))}${normalized.slice(-visible)}`;
}
