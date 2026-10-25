import { qrMatrix, qrSvgPath, qrViewBoxSize } from "../qrCode";
import { formatExamCode } from "../examCode";
import { buildExamCodeUrl } from "../examCodeLink";

/**
 * Printable per-student slips carrying each student's exam code.
 *
 * ## Why this exists at all
 *
 * The exam code is 80 bits because it can be brute-forced offline (see
 * examCode.ts), which makes it sixteen characters -- too many to read off
 * a screen and type reliably. So it has to be *scannable*, and a
 * classroom needs something physical to hand out: the self-service
 * population can read their code in the student dashboard, but
 * teacher-typed and CSV-imported students have no Postgres account at
 * all and no other channel exists for them. Without slips, that whole
 * group could not sit an exam.
 *
 * ## What the QR encodes
 *
 * A link to the take-test page with the roll number in the query and the
 * code in the **fragment** (examCodeLink.ts). Fragments are never
 * transmitted, so scanning with a phone camera opens the exam without the
 * credential touching a server, a log or a `Referer` header.
 *
 * Both the QR and the printed characters are shown. The QR is the happy
 * path; the text is what rescues a student whose camera will not focus on
 * a photocopy.
 *
 * Reuses `qrMatrix`/`qrSvgPath` from qrCode.ts -- the same encoder behind
 * certificate QRs, so a change to the encoding cannot land on one surface
 * and miss the other -- and the existing A4 `@media print` rules in
 * App.css (`.print-sheet`, `.no-print`).
 */

export type ExamCodeSlip = {
  rollNumber: number;
  /** The human-facing label, when the creator set one ("9A-07"). */
  displayRoll?: string;
  name: string;
  code: string;
};

type Props = {
  sessionPda: string;
  sessionName: string;
  slips: ExamCodeSlip[];
  /** Overridable so a test can render without `window`. */
  origin?: string;
};

function SlipQr({ url }: { url: string }) {
  const matrix = qrMatrix(url);
  const size = qrViewBoxSize(matrix);
  return (
    <svg
      className="slip-qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="Scan to open this exam"
      shapeRendering="crispEdges"
    >
      {/* An explicit white backing, not a transparent one: a dark-mode
          screenshot of a transparent QR inverts to unscannable. */}
      <rect width={size} height={size} fill="#ffffff" />
      <path d={qrSvgPath(matrix)} fill="#000000" />
    </svg>
  );
}

export default function ExamCodeSlips({ sessionPda, sessionName, slips, origin }: Props) {
  const base = origin ?? (typeof window !== "undefined" ? window.location.origin : "");

  if (slips.length === 0) return null;

  return (
    <div className="print-sheet exam-code-slips">
      {/* Printed once at the top. Deliberately blunt: these are
          credentials, and a sheet of them left on a desk is the realistic
          way they leak. */}
      <div className="slips-header">
        <h2>Exam codes — {sessionName}</h2>
        <p className="slips-warning">
          Each code lets its holder sit this exam as that student. Hand each slip only to the
          named student, and do not leave this sheet unattended. Codes cannot be changed after
          registration — if one is lost, reprint it from this page rather than issuing a new one.
        </p>
      </div>

      <div className="slips-grid">
        {slips.map((slip) => {
          const shownRoll = slip.displayRoll ?? String(slip.rollNumber);
          return (
            <div className="slip" key={`${slip.rollNumber}-${slip.code}`}>
              <div className="slip-body">
                <div className="slip-meta">
                  <div className="slip-exam">{sessionName}</div>
                  <div className="slip-name">{slip.name}</div>
                  <div className="slip-roll">Roll No. {shownRoll}</div>
                </div>
                <SlipQr url={buildExamCodeUrl(base, sessionPda, shownRoll, slip.code)} />
              </div>
              <div className="slip-code">
                <span className="slip-code-label">Exam code</span>
                {/* Grouped in fours and monospaced: this is the fallback
                    a student reads aloud or types when a camera will not
                    focus on a photocopy. */}
                <code>{formatExamCode(slip.code)}</code>
              </div>
              <div className="slip-hint">Scan the code, or enter your name, roll number and this code.</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
