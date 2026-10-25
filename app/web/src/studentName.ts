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
 * This used to be justified by the name being "a second factor behind an
 * exact CNIC-hash match". That hash no longer exists on-chain -- the roll
 * number replaced it -- so there is no first factor behind which this is
 * second, and permissive normalization here means two students whose names
 * differ only in spacing or punctuation are indistinguishable to
 * `resolveStudentLogin` and `findStudentSessions`.
 *
 * That is tolerable only because the name is a usability check rather than
 * a credential: it catches a mistyped roll number, it does not
 * authenticate anyone. The actual credential is being added separately
 * (see examCode.ts); until it lands, the roll number alone is sufficient
 * to act as a student.
 */
export function normalizeStudentName(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}
