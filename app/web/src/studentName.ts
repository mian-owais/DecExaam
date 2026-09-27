/**
 * How a typed name is compared to the one stored on-chain.
 *
 * The ID beside it has always been normalized hard -- `normalizeCnic`
 * strips every non-alphanumeric character -- while the name was only
 * trimmed and lowercased. That asymmetry silently locked students out: a
 * name pasted from a spreadsheet or a messaging app routinely carries a
 * non-breaking space (U+00A0), a zero-width space, or a double space, and
 * "Hadia Asif" typed with any of those did not match the stored
 * "HADIA ASIF". The student sees "no registration found" while typing
 * their name exactly as it appears on the roster.
 *
 * NFKC first, so compatibility forms (including U+00A0 -> space) fold
 * before anything else looks at them. Then everything that isn't a letter
 * or a digit goes, which covers spacing, punctuation and the invisible
 * characters, in any script -- `\p{L}` keeps non-Latin names intact rather
 * than deleting them the way an `[A-Z0-9]` filter would.
 *
 * Safe to be this permissive because the name is never the key. In
 * `resolveStudentLogin` it is a second factor behind an exact CNIC-hash
 * match, and in `findStudentSessions` the hash must match exactly too --
 * so the worst this can do is match a name that differs only in spacing
 * or punctuation from someone who already proved the same ID.
 */
export function normalizeStudentName(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}
