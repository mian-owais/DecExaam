import type { PublicKey } from "@solana/web3.js";

/**
 * Off-chain, creator-chosen display labels for on-chain roll numbers (e.g.
 * "9A-07" for a school that numbers by section) -- see db/schema.ts's
 * `rollLabels` table doc comment for why this is deliberately kept
 * separate from the on-chain, auto-assigned integer roll number that
 * actually derives a student's exam identity (rollNumber.ts's
 * deriveStudentKeypair). A label is entirely optional and purely
 * cosmetic: nothing here can ever change who a roll number identifies.
 */

export const MAX_ROLL_LABEL_LEN = 20;
export const ROLL_LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{0,19}$/;

export type RollLabelMap = Record<number, string>;

async function asJson<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => undefined);
  if (!res.ok) throw new Error((body as { error?: string } | undefined)?.error || `request failed (${res.status})`);
  return body as T;
}

/** Every roll label recorded for a test, keyed by roll number -- public, no auth required (matches the on-chain roster's own exposure level). */
export function fetchRollLabels(sessionPda: PublicKey): Promise<RollLabelMap> {
  return fetch(`/api/tests/${sessionPda.toBase58()}/meta?resource=rollLabels`, { credentials: "include" }).then((r) =>
    asJson<RollLabelMap>(r)
  );
}

/** Bulk-saves labels for a test -- the caller must be signed in as that test's on-chain authority wallet (enforced server-side). */
export function saveRollLabels(
  sessionPda: PublicKey,
  entries: { rollNumber: number; label: string }[]
): Promise<{ ok: true }> {
  return fetch(`/api/tests/${sessionPda.toBase58()}/meta?resource=rollLabels`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entries }),
    credentials: "include",
  }).then((r) => asJson<{ ok: true }>(r));
}

/** What to show for a roll number -- its label if one was set, otherwise the plain on-chain number. */
export function displayRoll(rollNumber: number, labels: RollLabelMap | null | undefined): string {
  return labels?.[rollNumber] ?? String(rollNumber);
}

/**
 * Resolves what a human typed into a "roll number" box back to the plain
 * on-chain integer that actually derives identity -- tried as a plain
 * number first (so every roll number typed before this feature existed
 * keeps working exactly as before), then as a case-insensitive match
 * against this session's labels. Null if neither resolves.
 */
export function resolveRollInput(input: string, labels: RollLabelMap | null | undefined): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const n = parseInt(trimmed, 10);
  if (Number.isFinite(n) && n > 0 && String(n) === trimmed) return n;
  if (!labels) return null;
  const needle = trimmed.toLowerCase();
  for (const [roll, label] of Object.entries(labels)) {
    if (label.trim().toLowerCase() === needle) return Number(roll);
  }
  return null;
}
