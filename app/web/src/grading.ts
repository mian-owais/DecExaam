/**
 * Grading, ranking and class statistics for the official result sheet.
 *
 * Everything here is a pure derivation over rows that already came off
 * the chain -- no fetching, no caching, no second source of truth. The
 * result sheet, the CSV export and the shareable summary all read the
 * same functions, so a grade shown on screen, printed on paper and
 * pasted into WhatsApp can never disagree.
 */

/** One row of the class as the sheet needs it: marks obtained out of `questionCount`, or nothing at all. */
export type ClassResultRow = {
  rollNumber: number;
  /** The roll number as a human should see it -- a creator-chosen label (rollLabels.ts) if one was set, otherwise `String(rollNumber)`. Purely cosmetic; every identity/lookup use in this app keeps using `rollNumber` itself. */
  displayRoll: string;
  name: string;
  cnicHash: number[];
  /** Marks obtained, or null when the submission hasn't been scored. */
  score: number | null;
  questionCount: number;
  scored: boolean;
  /**
   * A submission account exists at all, distinct from `scored`. Once a
   * session reaches "completed", every EXISTING submission has already
   * been scored (`endTest` blocks any new `submit_answer` before finalize
   * ever runs -- see the on-chain state machine in state.rs), so
   * `!scored` at that point should already imply "never submitted." This
   * field checks that directly rather than assuming it, since the
   * distinction matters: reclaiming a no-show's funds is safe, but doing
   * that to a real (if unscored, e.g. a partially-completed finalize)
   * attempt would destroy it.
   */
  hasSubmission: boolean;
  /**
   * Seconds from the exam's `start_time` to the candidate's most recent
   * recorded answer -- the closest thing the chain holds to "time taken".
   * `CandidateSubmission.timestamps` is written per question by
   * `submit_answer`, so the largest entry is when they last touched the
   * paper. Null when there is no submission, and 0 (rendered as "--")
   * when a submission was locked without a single answer ever being
   * recorded, since every timestamp is then still its initial zero.
   */
  timeTakenSeconds: number | null;
};

/** Marks as a 0..1 fraction, or null when this row has no marks to speak of. */
export function fractionOf(row: ClassResultRow): number | null {
  if (!row.scored || row.questionCount <= 0) return null;
  return (row.score ?? 0) / row.questionCount;
}

/** Marks as a whole-number percentage, or null. The one rounding rule the whole sheet uses. */
export function percentOf(row: ClassResultRow): number | null {
  const fraction = fractionOf(row);
  return fraction === null ? null : Math.round(fraction * 100);
}

/* ---------------------------------------------------------------------- */
/* Grades                                                                 */
/* ---------------------------------------------------------------------- */

export type GradeBand = { min: number; grade: string; label: string };

/**
 * Standard seven-band academic scale, highest first. Deliberately fixed
 * rather than derived from the pass mark: a school's letter grades mean
 * the same thing from one exam to the next, and only the *pass* line
 * moves (see `passMarkFor`). The single interaction between the two is
 * that nothing below the pass mark can be graded above F -- handled in
 * `gradeFor`, not by rewriting the table.
 */
export const GRADE_BANDS: GradeBand[] = [
  { min: 90, grade: "A+", label: "Outstanding" },
  { min: 80, grade: "A", label: "Excellent" },
  { min: 70, grade: "B", label: "Very good" },
  { min: 60, grade: "C", label: "Good" },
  { min: 50, grade: "D", label: "Satisfactory" },
  { min: 40, grade: "E", label: "Pass" },
  { min: 0, grade: "F", label: "Fail" },
];

const FAIL_BAND: GradeBand = GRADE_BANDS[GRADE_BANDS.length - 1];

/** The band a percentage falls in, with anything under `passPercent` forced to F. */
export function gradeFor(percent: number, passPercent: number): GradeBand {
  if (percent < passPercent) return FAIL_BAND;
  return GRADE_BANDS.find((band) => percent >= band.min) ?? FAIL_BAND;
}

/** Green / amber / red for a grade badge, matching `scoreTone`'s three-tier read used elsewhere in the app. */
export function gradeTone(percent: number, passPercent: number): "success" | "warning" | "danger" {
  if (percent < passPercent) return "danger";
  return percent >= 80 ? "success" : "warning";
}

/* ---------------------------------------------------------------------- */
/* Pass mark                                                              */
/* ---------------------------------------------------------------------- */

/**
 * The pass mark is a school's policy, not exam data -- the program has no
 * concept of one, and nothing on-chain can supply it. It is therefore a
 * per-session preference, remembered in localStorage so a teacher who
 * sets 50% once doesn't re-set it on every visit, and it is stated
 * explicitly on the printed sheet so a reader always knows which line the
 * pass/fail column was drawn at.
 */
export const PASS_MARK_OPTIONS = [33, 40, 50, 60, 70] as const;
export const DEFAULT_PASS_PERCENT = 40;

const PASS_MARK_KEY = "decexam:pass-marks";

function readPassMarks(): Record<string, number> {
  try {
    const parsed = JSON.parse(localStorage.getItem(PASS_MARK_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function loadPassPercent(sessionPda: string): number {
  const stored = readPassMarks()[sessionPda];
  return typeof stored === "number" && stored >= 0 && stored <= 100 ? stored : DEFAULT_PASS_PERCENT;
}

export function savePassPercent(sessionPda: string, percent: number): void {
  try {
    localStorage.setItem(PASS_MARK_KEY, JSON.stringify({ ...readPassMarks(), [sessionPda]: percent }));
  } catch {
    // Private-browsing / quota failures are not worth surfacing for a display preference.
  }
}

/* ---------------------------------------------------------------------- */
/* Ranking                                                                */
/* ---------------------------------------------------------------------- */

export type RankedRow = ClassResultRow & {
  /** 1-based position by marks, ties sharing a rank. Null for anyone with no marks -- an absentee has no position. */
  rank: number | null;
  percent: number | null;
};

/**
 * Standard competition ranking ("1224"): equal marks share a rank and the
 * next distinct score skips the ones consumed by the tie, which is what a
 * merit list on a school notice board does. Unscored and absent rows
 * carry `rank: null` rather than being crammed onto the end of the merit
 * order, since they were never in it.
 */
export function rankRows(rows: ClassResultRow[]): RankedRow[] {
  const scored = rows.filter((row) => row.scored).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  const rankByRoll = new Map<number, number>();
  let lastScore: number | null = null;
  let lastRank = 0;
  scored.forEach((row, index) => {
    const score = row.score ?? 0;
    if (lastScore === null || score !== lastScore) {
      lastRank = index + 1;
      lastScore = score;
    }
    rankByRoll.set(row.rollNumber, lastRank);
  });

  return rows.map((row) => ({
    ...row,
    rank: rankByRoll.get(row.rollNumber) ?? null,
    percent: percentOf(row),
  }));
}

/* ---------------------------------------------------------------------- */
/* Class statistics                                                       */
/* ---------------------------------------------------------------------- */

export type ClassStats = {
  /** Everyone on the roster. */
  total: number;
  /** Students with a submission account -- i.e. who actually sat the exam. */
  appeared: number;
  /** Registered but never submitted anything. */
  absent: number;
  /** Submissions that carry a final score; the denominator for every average below. */
  evaluated: number;
  /** Sat the exam but not yet scored by the authority. */
  awaitingResult: number;
  passed: number;
  failed: number;
  /** Passed as a percentage of `evaluated`, rounded to one decimal. Null when nothing is evaluated yet. */
  passRate: number | null;
  /** Mean marks across `evaluated`, to one decimal. Null when nothing is evaluated. */
  averageMarks: number | null;
  /** Mean marks as a whole-number percentage. Null when nothing is evaluated. */
  averagePercent: number | null;
  highest: number | null;
  lowest: number | null;
  /** Every student tied on the highest marks -- a merit list names all of them, not the first one found. */
  toppers: RankedRow[];
  questionCount: number;
};

export function summarizeClass(rows: RankedRow[], passPercent: number, questionCount: number): ClassStats {
  const appeared = rows.filter((row) => row.hasSubmission);
  const evaluated = rows.filter((row) => row.scored);
  const marks = evaluated.map((row) => row.score ?? 0);
  const passed = evaluated.filter((row) => (row.percent ?? 0) >= passPercent);
  const highest = marks.length > 0 ? Math.max(...marks) : null;
  const total = marks.reduce((sum, m) => sum + m, 0);
  const averageMarks = marks.length > 0 ? Math.round((total / marks.length) * 10) / 10 : null;

  return {
    total: rows.length,
    appeared: appeared.length,
    absent: rows.length - appeared.length,
    evaluated: evaluated.length,
    awaitingResult: appeared.length - evaluated.length,
    passed: passed.length,
    failed: evaluated.length - passed.length,
    passRate: evaluated.length > 0 ? Math.round((passed.length / evaluated.length) * 1000) / 10 : null,
    averageMarks,
    averagePercent:
      averageMarks !== null && questionCount > 0 ? Math.round((averageMarks / questionCount) * 100) : null,
    highest,
    lowest: marks.length > 0 ? Math.min(...marks) : null,
    toppers: highest === null ? [] : evaluated.filter((row) => (row.score ?? 0) === highest),
    questionCount,
  };
}

/* ---------------------------------------------------------------------- */
/* Formatting                                                             */
/* ---------------------------------------------------------------------- */

/** "1h 04m" / "12m 30s" / "48s" -- compact enough for a table cell at any width. */
export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return "--";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m ${String(secs).padStart(2, "0")}s`;
  return `${secs}s`;
}

/** Long-form exam date ("3 September 2026"), locale-formatted, from a unix seconds value. */
export function formatExamDate(unixSeconds: number | null): string {
  if (unixSeconds === null || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return "--";
  return new Date(unixSeconds * 1000).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/**
 * "4 Sep 2026, 12:19 PM". Month by name so the date is unambiguous
 * wherever it is read, and no seconds -- nobody needs them on a result
 * sheet or a certificate.
 *
 * Exported so the canvas-rendered certificate (certificateImage.ts) can
 * print exactly the same string as the on-screen one; when the two used
 * separate formatters the downloaded file and its preview disagreed.
 */
export function formatDateTime(date: Date): string {
  return date.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Exam date with clock time, for the sheet's fine print. */
export function formatExamDateTime(unixSeconds: number | null): string {
  if (unixSeconds === null || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return "--";
  return formatDateTime(new Date(unixSeconds * 1000));
}

/** The result a row should be reported as: the four states a sheet has to distinguish. */
export type ResultState = "pass" | "fail" | "pending" | "absent";

export function resultStateOf(row: RankedRow, passPercent: number): ResultState {
  if (!row.hasSubmission) return "absent";
  if (!row.scored) return "pending";
  return (row.percent ?? 0) >= passPercent ? "pass" : "fail";
}

export const RESULT_STATE_LABEL: Record<ResultState, string> = {
  pass: "Pass",
  fail: "Fail",
  pending: "Awaiting result",
  absent: "Absent",
};
