import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { PublicKey } from "@solana/web3.js";
import Badge from "./Badge";
import CopyableMono from "./CopyableMono";
import EmptyState from "./EmptyState";
import Icon from "./Icon";
import Skeleton from "./Skeleton";
import {
  RESULT_STATE_LABEL,
  formatDuration,
  gradeFor,
  gradeTone,
  resultStateOf,
  PASS_MARK_OPTIONS,
  type ClassStats,
  type RankedRow,
  type ResultState,
} from "../grading";

type IconName = Parameters<typeof Icon>[0]["name"];

export type SheetMeta = {
  examName: string;
  institution: string | null;
  className: string | null;
  examDateLabel: string;
  examDateTimeLabel: string;
  durationLabel: string;
  questionCount: number;
  // The test creator's white-label branding (creators.brandName/
  // brandLogoUri, see fetchCreatorBrand in creatorApi.ts) -- both null for
  // a creator who never set one, in which case the letterhead below falls
  // back to `institution` (the per-test listing org name) and then to
  // DecExam's own logo/wordmark, exactly as it did before this existed.
  brandName: string | null;
  brandLogoUrl: string | null;
};

type SortKey = "merit" | "roll" | "name" | "marksDesc" | "marksAsc" | "time";
type FilterKey = "all" | ResultState;

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "merit", label: "Merit order (rank)" },
  { key: "roll", label: "Roll number" },
  { key: "name", label: "Student name (A-Z)" },
  { key: "marksDesc", label: "Marks: high to low" },
  { key: "marksAsc", label: "Marks: low to high" },
  { key: "time", label: "Time taken: fastest first" },
];

const FILTER_OPTIONS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "All students" },
  { key: "pass", label: "Passed only" },
  { key: "fail", label: "Failed only" },
  { key: "pending", label: "Awaiting result" },
  { key: "absent", label: "Absent" },
];

const RESULT_TONE: Record<ResultState, "success" | "danger" | "neutral" | "warning"> = {
  pass: "success",
  fail: "danger",
  pending: "neutral",
  absent: "warning",
};

/** One figure in the sheet's summary band: a headline number plus the qualifier that makes it readable on its own. */
function SheetStat({
  icon,
  value,
  label,
  sub,
  tone = "neutral",
}: {
  icon: IconName;
  value: ReactNode;
  label: string;
  sub?: string;
  tone?: "neutral" | "accent" | "success" | "warning" | "danger";
}) {
  return (
    <div className={`sheet-stat sheet-stat-${tone}`}>
      <span className="sheet-stat-icon">
        <Icon name={icon} size={16} />
      </span>
      <span className="sheet-stat-value">{value}</span>
      <span className="sheet-stat-label">{label}</span>
      {sub && <span className="sheet-stat-sub">{sub}</span>}
    </div>
  );
}

/** A labelled entry in the letterhead's particulars block. */
function MetaItem({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="sheet-meta-item">
      <span className="sheet-meta-label">{label}</span>
      <span className="sheet-meta-value">{value}</span>
    </div>
  );
}

/**
 * The official class result sheet: letterhead, summary band, merit table
 * and attestation footer.
 *
 * Presentational only -- every figure arrives already derived (see
 * grading.ts), so this file decides how a result *looks*, never what it
 * is. Search, filter and sort are the exceptions: they are view state
 * with no meaning outside this component, and they deliberately do not
 * touch the exported CSV or the shared summary, both of which always
 * describe the whole class.
 */
export default function ClassResultSheet({
  sessionPda,
  rows,
  stats,
  loading,
  meta,
  passPercent,
  onPassPercentChange,
  verified,
  onShare,
  onPrint,
  onDownloadCsv,
  isAuthority,
  reclaimingRoll,
  onReclaim,
  onOpenDetails,
}: {
  sessionPda: PublicKey;
  rows: RankedRow[];
  stats: ClassStats;
  loading: boolean;
  meta: SheetMeta;
  passPercent: number;
  onPassPercentChange: (percent: number) => void;
  /** Answer-key verification result, or null while it is still being recomputed. */
  verified: boolean | null;
  onShare: () => void;
  onPrint: () => void;
  onDownloadCsv: () => void;
  isAuthority: boolean;
  reclaimingRoll: number | null;
  onReclaim: (row: RankedRow) => void;
  onOpenDetails: (rollNumber: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [sort, setSort] = useState<SortKey>("merit");

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = rows.filter((row) => {
      if (filter !== "all" && resultStateOf(row, passPercent) !== filter) return false;
      if (!needle) return true;
      return (
        row.name.toLowerCase().includes(needle) ||
        row.displayRoll.toLowerCase().includes(needle) ||
        String(row.rollNumber).includes(needle)
      );
    });

    const byRoll = (a: RankedRow, b: RankedRow) => a.rollNumber - b.rollNumber;
    // Unscored rows have no marks and no rank, so every marks-based sort
    // parks them at the end in roll order rather than letting them sort as
    // if they had scored zero -- an absentee ranked above a student who
    // genuinely scored 0 would misrepresent both.
    const marks = (row: RankedRow) => (row.scored ? row.score ?? 0 : null);
    const byMarks = (a: RankedRow, b: RankedRow, direction: 1 | -1) => {
      const av = marks(a);
      const bv = marks(b);
      if (av === null && bv === null) return byRoll(a, b);
      if (av === null) return 1;
      if (bv === null) return -1;
      return av === bv ? byRoll(a, b) : (av - bv) * direction;
    };

    const sorted = [...filtered];
    switch (sort) {
      case "merit":
        sorted.sort((a, b) => {
          if (a.rank === null && b.rank === null) return byRoll(a, b);
          if (a.rank === null) return 1;
          if (b.rank === null) return -1;
          return a.rank === b.rank ? byRoll(a, b) : a.rank - b.rank;
        });
        break;
      case "roll":
        sorted.sort(byRoll);
        break;
      case "name":
        sorted.sort((a, b) => a.name.localeCompare(b.name) || byRoll(a, b));
        break;
      case "marksDesc":
        sorted.sort((a, b) => byMarks(a, b, -1));
        break;
      case "marksAsc":
        sorted.sort((a, b) => byMarks(a, b, 1));
        break;
      case "time":
        sorted.sort((a, b) => {
          const av = a.timeTakenSeconds || null;
          const bv = b.timeTakenSeconds || null;
          if (av === null && bv === null) return byRoll(a, b);
          if (av === null) return 1;
          if (bv === null) return -1;
          return av === bv ? byRoll(a, b) : av - bv;
        });
        break;
    }
    return sorted;
  }, [rows, query, filter, sort, passPercent]);

  const filtersActive = query.trim().length > 0 || filter !== "all";

  return (
    <section className="card result-sheet print-sheet" id="class-result-sheet">
      <header className="sheet-head">
        <div className="sheet-brand">
          {/* Unconditional element, brand-dependent src: the box always
              exists so the header layout never reflows between a branded
              and an unbranded creator. */}
          <img src={meta.brandLogoUrl ?? "/decexam-logo.png"} alt="" className="sheet-brand-logo" />
          <div className="sheet-brand-text">
            {/* Precedence: the creator's own brand name, then the
                per-test listing org name, then DecExam -- preserves
                today's behavior exactly for a creator with no brand but a
                per-test org name set. */}
            <p className="sheet-org">{meta.brandName ?? meta.institution ?? "DecExam"}</p>
            <h2 className="sheet-title">Statement of Examination Results</h2>
            <p className="sheet-subtitle">Consolidated class result sheet</p>
          </div>
        </div>
        <div className="sheet-head-actions no-print">
          <button type="button" className="btn-primary icon-button" onClick={onShare}>
            <Icon name="share" size={15} />
            Share results
          </button>
          <button type="button" className="icon-button" onClick={onPrint}>
            <Icon name="printer" size={15} />
            Print
          </button>
          <button type="button" className="icon-button" onClick={onDownloadCsv}>
            <Icon name="download" size={15} />
            CSV
          </button>
        </div>
      </header>

      <div className="sheet-meta">
        <MetaItem label="Examination" value={meta.examName} />
        <MetaItem label="Class / group" value={meta.className ?? <span className="sheet-meta-empty">Not recorded</span>} />
        <MetaItem
          label="Date of examination"
          value={
            <>
              {meta.examDateLabel}
              <span className="sheet-meta-note">{meta.examDateTimeLabel}</span>
            </>
          }
        />
        <MetaItem
          label="Total marks"
          value={
            <>
              {meta.questionCount}
              <span className="sheet-meta-note">Duration {meta.durationLabel}</span>
            </>
          }
        />
        <MetaItem
          label="Pass mark"
          value={
            <>
              {passPercent}%
              <span className="sheet-meta-note">
                {Math.ceil((passPercent / 100) * meta.questionCount)} of {meta.questionCount} marks
              </span>
            </>
          }
        />
        <MetaItem label="Result reference" value={<CopyableMono value={sessionPda.toBase58()} head={6} tail={6} />} />
      </div>

      {/* The seal is the whole point of the sheet being digital: it says
          the marks below were checked against an answer key that was
          committed, publicly and immutably, before the exam started. */}
      <div className={`sheet-seal${verified === false ? " sheet-seal-bad" : ""}`}>
        <span className="sheet-seal-icon">
          <Icon name={verified === false ? "alert" : "shield"} size={18} />
        </span>
        <p>
          {verified === null
            ? "Verifying the revealed answer key against its pre-exam commitment..."
            : verified
              ? "Verified on-chain. Every mark below was awarded against the answer key committed before this exam began, and can be independently re-checked by anyone holding this link."
              : "WARNING: the revealed answer key does not match the commitment made before the exam. These results should not be treated as official until this is resolved."}
        </p>
      </div>

      {loading ? (
        <Skeleton height={220} />
      ) : (
        <>
          <div className="sheet-stats">
            <SheetStat icon="users" value={stats.total} label="Total students" sub={`${stats.appeared} appeared`} />
            <SheetStat
              icon="check"
              value={stats.passed}
              label="Passed"
              tone="success"
              sub={`at or above ${passPercent}%`}
            />
            <SheetStat
              icon="fileX"
              value={stats.failed}
              label="Failed"
              tone="danger"
              sub={stats.absent > 0 ? `${stats.absent} absent (not counted)` : "of those evaluated"}
            />
            <SheetStat
              icon="bar"
              value={stats.passRate !== null ? `${stats.passRate}%` : "--"}
              label="Pass percentage"
              tone={stats.passRate !== null && stats.passRate >= 50 ? "success" : "warning"}
              sub={`${stats.passed} of ${stats.evaluated} evaluated`}
            />
            <SheetStat
              icon="activity"
              value={stats.averageMarks !== null ? `${stats.averageMarks}` : "--"}
              label="Class average"
              tone="accent"
              sub={stats.averagePercent !== null ? `${stats.averagePercent}% of ${stats.questionCount} marks` : undefined}
            />
            <SheetStat
              icon="award"
              value={stats.highest !== null ? `${stats.highest}` : "--"}
              label="Highest marks"
              tone="success"
              sub={stats.toppers.length > 0 ? stats.toppers.map((t) => t.name).join(", ") : undefined}
            />
            <SheetStat
              icon="arrowDown"
              value={stats.lowest !== null ? `${stats.lowest}` : "--"}
              label="Lowest marks"
              tone="warning"
              sub={stats.questionCount > 0 ? `out of ${stats.questionCount}` : undefined}
            />
            <SheetStat
              icon="clock"
              value={stats.awaitingResult}
              label="Awaiting result"
              sub={stats.awaitingResult > 0 ? "submitted but not yet scored" : "all submissions scored"}
            />
          </div>

          <div className="sheet-controls no-print">
            <div className="sheet-search">
              <Icon name="search" size={15} className="sheet-search-icon" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by student name or roll number"
                aria-label="Search students"
              />
            </div>
            <label className="sheet-control">
              <span>Show</span>
              <select value={filter} onChange={(e) => setFilter(e.target.value as FilterKey)}>
                {FILTER_OPTIONS.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="sheet-control">
              <span>Sort by</span>
              <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
                {SORT_OPTIONS.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="sheet-control">
              <span>Pass mark</span>
              <select value={passPercent} onChange={(e) => onPassPercentChange(Number(e.target.value))}>
                {PASS_MARK_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}%
                  </option>
                ))}
              </select>
            </label>
            <p className="sheet-count">
              {visible.length === rows.length
                ? `${rows.length} student${rows.length === 1 ? "" : "s"}`
                : `${visible.length} of ${rows.length} students`}
            </p>
          </div>

          {rows.length === 0 ? (
            <EmptyState
              icon="users"
              title="No students registered"
              description="No one was registered for this examination, so there is nothing to report."
            />
          ) : visible.length === 0 ? (
            <EmptyState
              icon="search"
              title="No matching students"
              description="No student on this roster matches the current search and filter."
              action={
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setFilter("all");
                  }}
                >
                  Clear filters
                </button>
              }
            />
          ) : (
            <>
              {filtersActive && (
                <p className="hint no-print">
                  Showing a filtered view. Exports, printouts and shared summaries always cover the whole class.
                </p>
              )}
              <div className="table-scroll table-cards sheet-table-wrap">
                <table className="sheet-table">
                  <thead>
                    <tr>
                      <th scope="col">Rank</th>
                      <th scope="col">Roll No.</th>
                      <th scope="col">Student name</th>
                      <th scope="col">Marks</th>
                      <th scope="col">%</th>
                      <th scope="col">Grade</th>
                      <th scope="col">Result</th>
                      <th scope="col">Time taken</th>
                      <th scope="col" className="no-print">
                        <span className="sr-only-th">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((row) => {
                      const state = resultStateOf(row, passPercent);
                      const percent = row.percent;
                      const band = percent !== null ? gradeFor(percent, passPercent) : null;
                      return (
                        <tr key={row.rollNumber} className={`sheet-row sheet-row-${state}`}>
                          <td data-label="Rank" className="sheet-rank">
                            {row.rank !== null ? (
                              <span className={row.rank <= 3 ? `rank-pill rank-pill-${row.rank}` : "rank-pill"}>
                                {row.rank}
                              </span>
                            ) : (
                              <span className="sheet-dash">--</span>
                            )}
                          </td>
                          <td data-label="Roll No." className="cell-nowrap sheet-roll">
                            {row.displayRoll}
                          </td>
                          <td data-label="Student name" className="sheet-name">
                            {row.name}
                          </td>
                          <td data-label="Marks" className="sheet-marks">
                            {row.scored ? (
                              <span className="sheet-marks-value">
                                <strong>{row.score}</strong>
                                <span className="sheet-marks-total">/{meta.questionCount}</span>
                              </span>
                            ) : (
                              <span className="sheet-dash">--</span>
                            )}
                          </td>
                          <td data-label="Percentage">
                            {percent !== null ? `${percent}%` : <span className="sheet-dash">--</span>}
                          </td>
                          <td data-label="Grade">
                            {band && percent !== null ? (
                              <Badge tone={gradeTone(percent, passPercent)}>{band.grade}</Badge>
                            ) : (
                              <span className="sheet-dash">--</span>
                            )}
                          </td>
                          <td data-label="Result">
                            <Badge tone={RESULT_TONE[state]}>{RESULT_STATE_LABEL[state]}</Badge>
                          </td>
                          <td data-label="Time taken" className="cell-nowrap">
                            {formatDuration(row.timeTakenSeconds)}
                          </td>
                          <td className="no-print">
                            <div className="row wrap" style={{ gap: 8 }}>
                              <Link
                                className="icon-button"
                                to={`/session/${sessionPda.toBase58()}/results?roll=${row.rollNumber}`}
                                onClick={() => onOpenDetails(row.rollNumber)}
                              >
                                details
                                <Icon name="arrowRight" size={14} />
                              </Link>
                              {isAuthority && !row.hasSubmission && (
                                <button
                                  type="button"
                                  disabled={reclaimingRoll !== null}
                                  onClick={() => onReclaim(row)}
                                >
                                  {reclaimingRoll === row.rollNumber ? "Removing..." : "Remove & recover"}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <footer className="sheet-foot">
            <div className="sheet-legend">
              <p className="sheet-legend-title">Grading scale</p>
              <p className="sheet-legend-bands">
                A+ 90-100 &middot; A 80-89 &middot; B 70-79 &middot; C 60-69 &middot; D 50-59 &middot; E 40-49
                &middot; F below the {passPercent}% pass mark
              </p>
            </div>
            <div className="sheet-signatures print-only">
              <div className="sheet-signature">
                <span className="sheet-signature-line" />
                Examiner / Class teacher
              </div>
              <div className="sheet-signature">
                <span className="sheet-signature-line" />
                Controller of Examinations
              </div>
            </div>
          </footer>
        </>
      )}
    </section>
  );
}
