import { useLog } from "../log";
import { describeError } from "../solana";
import { MAX_QUESTIONS } from "../questionTypes";
import { MAX_CSV_OPTIONS, buildQuestionCsvTemplate, questionsFromCsv } from "../questionCsv";
import { downloadBlob } from "../certificateImage";
import type { Draft } from "./QuestionEditor";

/**
 * Sibling to AiQuestionPanel.tsx, for a creator who already has an exact
 * question bank (their own Google Form, a paid question-bank export,
 * anything already written) and wants it in DecExam verbatim -- not
 * regenerated. See questionCsv.ts's own doc comment for why that's a
 * different thing from what the AI panel does, even grounded in a PDF.
 *
 * Deliberately no busy/loading state: parsing a CSV is synchronous and
 * effectively instant, unlike the AI panel's network round-trip.
 *
 * Template first, then upload -- the same order RegisterStudents.tsx
 * offers for its student list, and for the same reason: the parser
 * accepts a fixed set of columns, and nothing on a bare file input tells
 * a creator what those are. Handing them a file that already parses is
 * more reliable than describing the format and hoping.
 */
export default function ImportQuestionsPanel({
  existingCount,
  onImported,
}: {
  existingCount: number;
  onImported: (drafts: Draft[]) => void;
}) {
  const { log } = useLog();
  const remaining = Math.max(MAX_QUESTIONS - existingCount, 0);

  const handleDownloadTemplate = () => {
    downloadBlob(
      new Blob([buildQuestionCsvTemplate()], { type: "text/csv;charset=utf-8;" }),
      "decexam-question-bank.csv"
    );
  };

  const handleUploadCsv = async (file: File) => {
    try {
      const { drafts, skipped } = questionsFromCsv(await file.text());
      if (drafts.length === 0 && skipped.length === 0) {
        log("error: no rows found in that file");
        return;
      }
      const accepted = remaining > 0 ? drafts.slice(0, remaining) : [];
      const overflow = drafts.length - accepted.length;
      if (accepted.length > 0) onImported(accepted);

      if (accepted.length > 0) {
        log(`imported ${accepted.length} question(s) from file -- review them below before creating the test`);
      }
      if (overflow > 0) {
        log(
          `error: ${overflow} question(s) weren't imported -- this test is already at the ${MAX_QUESTIONS}-question limit`
        );
      }
      if (skipped.length > 0) {
        log(
          `error: skipped ${skipped.length} row(s): ${skipped.map((s) => `row ${s.row} (${s.reason})`).join("; ")}`
        );
      }
    } catch (err) {
      log(`error: ${describeError(err)}`);
    }
  };

  return (
    <section className="card">
      <h2>Import an existing question bank</h2>
      {/* The column list used to sit here as a third line of its own. It
          said nothing the notes below don't, and nothing the downloaded
          file's own header row doesn't show the moment it opens -- and
          this card is paired with a much shorter one, so every line it
          carries is a line of empty column beside it. */}
      <div className="row wrap" style={{ marginBottom: 12 }}>
        {/* Not disabled at the question limit, unlike the upload beside
            it: wanting the format is independent of having room to use it
            on this particular test. */}
        <button type="button" onClick={handleDownloadTemplate}>
          Download question template (CSV)
        </button>
        <label className="row" style={{ marginBottom: 0 }}>
          <span className="hint" style={{ margin: 0 }}>
            or upload a filled-in one:
          </span>
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={remaining <= 0}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleUploadCsv(file);
              e.target.value = "";
            }}
          />
        </label>
      </div>
      {/* Folded away rather than printed in full. This card is paired
          with the listing card in a .card-row-2, and spelling the rules
          out inline made it ~330px against that card's 110px -- a 220px
          hole in the column beside it, the same defect .card-row-2's
          is-expanded modifier exists to avoid. Collapsed, this is one
          line, and the rules are still one click from the button they
          describe. */}
      <details>
        <summary>CSV format notes</summary>
        <p className="hint">
          Columns are <strong>Type</strong>, <strong>Prompt</strong>, <strong>Correct Answer</strong>,
          then up to {MAX_CSV_OPTIONS} option columns. Type is mcq or trueFalse. For an mcq row the
          correct answer is the option's letter (A, B, C...) or its exact text; for a trueFalse row it is
          True or False, and the option columns stay empty.
        </p>
        {/* The one real ambiguity in the format, stated rather than left
            to be discovered: resolveCorrectOption() tries a letter match
            before a text match, so a single-character option resolves as
            a position. */}
        <p className="hint">
          If an option's entire text is a single letter, give the correct answer as that option's
          position -- a one-character answer is always read as a letter, never as the text.
        </p>
      </details>
    </section>
  );
}
