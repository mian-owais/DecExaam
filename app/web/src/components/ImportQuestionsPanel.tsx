import { useLog } from "../log";
import { describeError } from "../solana";
import { MAX_QUESTIONS } from "../questionTypes";
import { buildQuestionCsvTemplate, questionsFromCsv } from "../questionCsv";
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
    const csv = buildQuestionCsvTemplate();
    downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8;" }), "decexam-question-bank-template.csv");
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
      <div className="row wrap" style={{ marginBottom: 12 }}>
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
    </section>
  );
}
