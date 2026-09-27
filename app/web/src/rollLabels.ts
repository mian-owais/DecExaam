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

/** One test's roll number, as found by searching every test for a label. */
export type RollLabelMatch = { testPda: string; rollNumber: number };

/**
 * Every `(test, roll number)` carrying this label, across all tests -- one
 * request, however many tests exist.
 *
 * Replaces fetching each candidate session's whole label map separately.
 * See api/tests/meta.ts's handleRollLabelSearch for why that fan-out had
 * to go. Deliberately NOT wrapped in a catch here: a failed search is not
 * "no matches", and callers must be able to tell the difference.
 */
export function searchRollLabel(label: string): Promise<RollLabelMatch[]> {
  return fetch(`/api/tests/meta?resource=rollLabelSearch&label=${encodeURIComponent(label)}`).then((r) =>
    asJson<RollLabelMatch[]>(r)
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

/**
 * Turns what a creator typed in the "Roll No." box into either an on-chain
 * roll number or a display label.
 *
 * A plain positive integer is taken as the real roll number and used as
 * the registration PDA's seed. Anything else -- "9A-07", "24BSCS046" --
 * stays a display label over an auto-assigned number, which is what the
 * label layer has always been for.
 *
 * The distinction earns its keep in retries. A roll number the creator
 * supplied is stable, so "is this student already registered?" is
 * answerable before sending and a half-failed batch can be re-run safely.
 * An auto-assigned one isn't: re-running would hand out fresh numbers and
 * register everybody a second time. That guarantee used to come from
 * hashing a government ID; the roll number carries it now.
 */
export function parseRollInput(raw: string): { rollNumber?: number; label?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    // u32 on-chain, and 0 is not a roll number anyone uses.
    if (Number.isSafeInteger(n) && n > 0 && n <= 4_294_967_295) return { rollNumber: n };
  }
  return { label: trimmed };
}
