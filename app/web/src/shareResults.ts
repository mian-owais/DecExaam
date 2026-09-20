/**
 * Turning a scored class into something that can leave the page: a
 * human-readable summary, the channels that carry it (WhatsApp, e-mail,
 * the device's own share sheet, the clipboard), the CSV export, and the
 * print/PDF path.
 *
 * The summary is generated from the same `ClassStats` the dashboard tiles
 * render, so a result pasted into a parents' group says exactly what the
 * sheet says.
 */

import { buildCsv } from "./csv";
import {
  RESULT_STATE_LABEL,
  formatDuration,
  gradeFor,
  resultStateOf,
  type ClassStats,
  type RankedRow,
} from "./grading";

export type ShareContext = {
  examName: string;
  institution: string | null;
  className: string | null;
  /** Already formatted for display -- `formatExamDate` upstream, so the sheet and the message agree. */
  examDate: string;
  /** Canonical, shareable link to this result sheet. */
  url: string;
  stats: ClassStats;
  passPercent: number;
};

/** One "Label: value" line, dropped entirely when there is no value -- no "Class: --" in a shared message. */
function line(label: string, value: string | null | undefined): string | null {
  return value ? `${label}: ${value}` : null;
}

/**
 * The message that actually gets shared. Plain text on purpose: WhatsApp,
 * an e-mail body, an SMS and the clipboard all render it identically,
 * whereas markdown would show literal asterisks in three of the four.
 */
export function buildClassSummary(ctx: ShareContext): string {
  const { stats, passPercent } = ctx;
  const topperNames = stats.toppers.map((t) => t.name).join(", ");

  const blocks: (string | null)[][] = [
    [
      "DecExam -- Class Result Sheet",
      "==============================",
      line("Exam", ctx.examName),
      line("Institution", ctx.institution),
      line("Class", ctx.className),
      line("Date", ctx.examDate),
    ],
    [
      `Total students: ${stats.total}`,
      `Appeared: ${stats.appeared}` + (stats.absent > 0 ? `   Absent: ${stats.absent}` : ""),
      stats.evaluated > 0 ? `Passed: ${stats.passed}   Failed: ${stats.failed}` : null,
      stats.passRate !== null ? `Pass percentage: ${stats.passRate}%  (pass mark ${passPercent}%)` : null,
      stats.averageMarks !== null
        ? `Class average: ${stats.averageMarks}/${stats.questionCount} (${stats.averagePercent}%)`
        : null,
      stats.highest !== null ? `Highest marks: ${stats.highest}/${stats.questionCount}` : null,
      stats.lowest !== null ? `Lowest marks: ${stats.lowest}/${stats.questionCount}` : null,
      topperNames ? `Top of the class: ${topperNames}` : null,
      stats.awaitingResult > 0 ? `Awaiting result: ${stats.awaitingResult}` : null,
    ],
    [
      "Every mark above is recorded on the Solana blockchain and can be independently verified against the",
      "answer key committed before the exam began.",
      "",
      `Full result sheet: ${ctx.url}`,
    ],
  ];

  return blocks
    .map((block) => block.filter((entry): entry is string => entry !== null).join("\n"))
    .filter((block) => block.length > 0)
    .join("\n\n");
}

/** Subject line for the e-mail channel. */
export function buildShareSubject(ctx: ShareContext): string {
  return `${ctx.examName} -- Class Result Sheet${ctx.className ? ` (${ctx.className})` : ""}`;
}

/* ---------------------------------------------------------------------- */
/* Channels                                                               */
/* ---------------------------------------------------------------------- */

/** wa.me is WhatsApp's own universal link -- it opens the installed app on mobile and Web WhatsApp on desktop. */
export function whatsappUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export function mailtoUrl(subject: string, body: string): string {
  return `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/**
 * Whether the device can hand this off to its own share sheet.
 *
 * `canShare` is checked in addition to `share` because desktop Chrome
 * exposes `navigator.share` but refuses non-trivial payloads outside a
 * user gesture on some platforms; asking it directly about the payload
 * shape avoids offering a button that throws. Guarded for SSR-free
 * safety anyway since this module is imported by a lazily-loaded page.
 */
export function canNativeShare(payload: ShareData): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") return false;
  if (typeof navigator.canShare === "function") return navigator.canShare(payload);
  return true;
}

/** Returns false when the user simply dismissed the share sheet, so callers don't report that as an error. */
export async function nativeShare(payload: ShareData): Promise<boolean> {
  try {
    await navigator.share(payload);
    return true;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return false;
    throw err;
  }
}

/* ---------------------------------------------------------------------- */
/* CSV                                                                    */
/* ---------------------------------------------------------------------- */

/**
 * The spreadsheet form of exactly what the sheet shows -- same columns,
 * same order, same grades -- so a teacher who exports it can reconcile it
 * against the printed copy line for line.
 */
export function buildResultCsv(rows: RankedRow[], passPercent: number, questionCount: number): string {
  // Merit order, matching the sheet's default view -- exporting in roll
  // order instead leaves the Rank column reading 4,1,2,3 down the
  // spreadsheet, which looks like the export got shuffled. Unranked rows
  // (absent, or not yet scored) follow in roll order.
  const ordered = [...rows].sort((a, b) => {
    if (a.rank === null && b.rank === null) return a.rollNumber - b.rollNumber;
    if (a.rank === null) return 1;
    if (b.rank === null) return -1;
    return a.rank === b.rank ? a.rollNumber - b.rollNumber : a.rank - b.rank;
  });

  const header = [
    "Rank",
    "Roll Number",
    "Student Name",
    "Marks Obtained",
    "Total Marks",
    "Percentage",
    "Grade",
    "Result",
    "Time Taken",
  ];
  const body = ordered.map((row) => {
    const state = resultStateOf(row, passPercent);
    const percent = row.percent;
    return [
      row.rank !== null ? String(row.rank) : "",
      String(row.rollNumber),
      row.name,
      row.scored ? String(row.score ?? 0) : "",
      String(questionCount),
      percent !== null ? `${percent}%` : "",
      percent !== null ? gradeFor(percent, passPercent).grade : "",
      RESULT_STATE_LABEL[state],
      row.timeTakenSeconds ? formatDuration(row.timeTakenSeconds) : "",
    ];
  });
  return buildCsv([header, ...body]);
}

/* ---------------------------------------------------------------------- */
/* Print / PDF                                                            */
/* ---------------------------------------------------------------------- */

/**
 * Prints the result sheet, optionally under a chosen document title.
 *
 * There is no PDF library in this app and adding one to render a table
 * would be a large dependency producing a worse-looking page than the
 * stylesheet already describes: every browser's print pipeline offers
 * "Save as PDF" (iOS and Android included) and renders real, selectable,
 * vector text from the same CSS the screen uses. So "Download PDF" and
 * "Print" are the same call, and the only difference is the title --
 * which is what browsers use as the suggested PDF filename, so setting it
 * turns "results.pdf" into something a school can file.
 *
 * The title is restored on `afterprint`, with a timeout as a fallback:
 * Safari has historically not fired `afterprint` at all, and leaving the
 * tab permanently renamed would be a visible bug long after the dialog
 * closed.
 */
export async function printResultSheet(documentTitle?: string): Promise<void> {
  // A creator's brand logo (ClassResultSheet.tsx's .sheet-brand-logo) is a
  // network-fetched image, unlike everything else on the sheet, which is
  // plain text laid out by the stylesheet already loaded. `window.print()`
  // snapshots whatever is currently laid out -- if the logo hasn't
  // decoded yet, it prints as a blank box, and there is no user-visible
  // sign anything went wrong. `.decode()` resolves once the image is
  // actually ready to paint, which is strictly stronger than `.complete`
  // (that only means the network fetch finished, not that decoding has).
  // `.catch()` is required, not optional: decode() rejects for a broken
  // image (a 404'd logo, say), and printing the rest of the sheet must
  // proceed regardless.
  const logo = document.querySelector<HTMLImageElement>("#class-result-sheet .sheet-brand-logo");
  if (logo && !logo.complete) await logo.decode().catch(() => {});

  if (!documentTitle) {
    window.print();
    return;
  }

  const previousTitle = document.title;
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    document.title = previousTitle;
    window.removeEventListener("afterprint", restore);
  };

  document.title = documentTitle;
  window.addEventListener("afterprint", restore);
  window.setTimeout(restore, 60_000);

  // A frame's grace so the renamed document is what the print dialog picks
  // up -- `window.print()` blocks synchronously, and setting the title in
  // the same task can be read after the dialog has already captured it.
  window.requestAnimationFrame(() => window.print());
}

/** "physics-midterm-class-result-2026-09-03" -- a filename a school can file without renaming it. */
export function resultSheetFilename(examName: string, examDateIso: string): string {
  const slug = examName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${slug || "decexam"}-class-result-${examDateIso}`;
}
