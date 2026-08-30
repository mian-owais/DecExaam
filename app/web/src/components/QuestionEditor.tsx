import { AnswerKeyEntry, emptyAnswerKeyEntry, newQuestion, Question, QuestionType } from "../questionTypes";

export type Draft = { question: Question; answerKey: AnswerKeyEntry };

export function newDraft(type: QuestionType): Draft {
  const question = newQuestion(type);
  return { question, answerKey: emptyAnswerKeyEntry(question) };
}

const TYPE_LABELS: Record<QuestionType, string> = {
  mcq: "Multiple choice",
  trueFalse: "True / False",
};

export default function QuestionEditor({
  index,
  draft,
  onChange,
  onRemove,
  selected,
  onToggleSelect,
}: {
  index: number;
  draft: Draft;
  onChange: (draft: Draft) => void;
  onRemove: () => void;
  selected?: boolean;
  onToggleSelect?: () => void;
}) {
  const { question, answerKey } = draft;

  const setPrompt = (prompt: string) => onChange({ ...draft, question: { ...question, prompt } });

  const setType = (type: QuestionType) => onChange(newDraft(type));

  return (
    <div className="card">
      {/* A single two-item row (title left, Remove right) rather than
          bundling Remove in with the type select on the right: with three
          items and `flex-wrap`, a too-narrow screen wraps the whole
          right-hand group onto its own line, and `justify-content:
          space-between` has nothing left to distribute across a line
          holding just one group -- both the select and Remove collapse to
          the left instead of staying right-aligned. Two items on their own
          row reliably keeps Remove pinned top-right at any width; the type
          select gets a full-width row of its own below instead. */}
      <div className="row" style={{ justifyContent: "space-between" }}>
        <label className="row" style={{ gap: 8 }}>
          {onToggleSelect && (
            <input type="checkbox" checked={!!selected} onChange={onToggleSelect} aria-label={`Select question ${index + 1}`} />
          )}
          <strong>Question {index + 1}</strong>
        </label>
        <button type="button" onClick={onRemove}>
          Remove
        </button>
      </div>

      <div className="row wrap" style={{ marginTop: 10, marginBottom: 12 }}>
        <select value={question.type} onChange={(e) => setType(e.target.value as QuestionType)}>
          {(Object.keys(TYPE_LABELS) as QuestionType[]).map((t) => (
            <option key={t} value={t}>
              {TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </div>

      <label>
        Prompt
        <textarea
          rows={2}
          className="prompt-input"
          value={question.prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Question text"
        />
      </label>

      {question.type === "mcq" && answerKey.type === "mcq" && (
        <McqEditor
          options={question.options}
          correctOptionIndex={answerKey.correctOptionIndex}
          onChange={(options, correctOptionIndex) =>
            onChange({
              question: { ...question, options },
              answerKey: { type: "mcq", correctOptionIndex },
            })
          }
        />
      )}

      {question.type === "trueFalse" && answerKey.type === "trueFalse" && (
        <div className="row wrap">
          <label className="row">
            <input
              type="radio"
              checked={answerKey.correct === true}
              onChange={() => onChange({ ...draft, answerKey: { type: "trueFalse", correct: true } })}
            />{" "}
            True
          </label>
          <label className="row">
            <input
              type="radio"
              checked={answerKey.correct === false}
              onChange={() => onChange({ ...draft, answerKey: { type: "trueFalse", correct: false } })}
            />{" "}
            False
          </label>
        </div>
      )}
    </div>
  );
}

function McqEditor({
  options,
  correctOptionIndex,
  onChange,
}: {
  options: string[];
  correctOptionIndex: number;
  onChange: (options: string[], correctOptionIndex: number) => void;
}) {
  return (
    <div>
      {options.map((opt, i) => (
        <div className="row wrap" key={i} style={{ marginBottom: 6 }}>
          <label className="tap-target" title="correct answer" aria-label={`Mark option ${i + 1} as the correct answer`}>
            <input
              type="radio"
              checked={correctOptionIndex === i}
              onChange={() => onChange(options, i)}
            />
          </label>
          <textarea
            rows={1}
            className="answer-input"
            value={opt}
            onChange={(e) => {
              const next = [...options];
              next[i] = e.target.value;
              onChange(next, correctOptionIndex);
            }}
            placeholder={`Option ${i + 1}`}
          />
          <button
            type="button"
            disabled={options.length <= 2}
            onClick={() => {
              const next = options.filter((_, oi) => oi !== i);
              onChange(next, correctOptionIndex >= next.length ? 0 : correctOptionIndex);
            }}
          >
            x
          </button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...options, ""], correctOptionIndex)}>
        + option
      </button>
    </div>
  );
}
