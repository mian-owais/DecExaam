import {
  AnswerKeyEntry,
  emptyAnswerKeyEntry,
  MAX_ACCEPTED_PER_QUESTION,
  newQuestion,
  Question,
  QuestionType,
} from "../questionTypes";

export type Draft = { question: Question; answerKey: AnswerKeyEntry };

export function newDraft(type: QuestionType): Draft {
  const question = newQuestion(type);
  return { question, answerKey: emptyAnswerKeyEntry(question) };
}

const TYPE_LABELS: Record<QuestionType, string> = {
  mcq: "Multiple choice",
  trueFalse: "True / False",
  blank: "Fill in the blank",
  matching: "Matching",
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

      {question.type === "blank" && answerKey.type === "blank" && (
        <label>
          Accepted answers (comma-separated, up to {MAX_ACCEPTED_PER_QUESTION})
          <textarea
            rows={1}
            className="answer-input"
            value={answerKey.accepted.join(", ")}
            onChange={(e) =>
              onChange({
                ...draft,
                answerKey: {
                  type: "blank",
                  accepted: e.target.value.split(",").slice(0, MAX_ACCEPTED_PER_QUESTION),
                },
              })
            }
            placeholder="colour, color"
          />
        </label>
      )}

      {question.type === "matching" && answerKey.type === "matching" && (
        <MatchingEditor
          left={question.left}
          right={question.right}
          correctRightIndices={answerKey.correctRightIndices}
          onChange={(left, right, correctRightIndices) =>
            onChange({
              question: { ...question, left, right },
              answerKey: { type: "matching", correctRightIndices },
            })
          }
        />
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
          <input
            type="radio"
            checked={correctOptionIndex === i}
            onChange={() => onChange(options, i)}
            title="correct answer"
          />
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

function MatchingEditor({
  left,
  right,
  correctRightIndices,
  onChange,
}: {
  left: string[];
  right: string[];
  correctRightIndices: number[];
  onChange: (left: string[], right: string[], correctRightIndices: number[]) => void;
}) {
  return (
    <div>
      {left.map((l, i) => (
        <div className="row wrap" key={i} style={{ marginBottom: 6 }}>
          <textarea
            rows={1}
            className="answer-input"
            value={l}
            onChange={(e) => {
              const next = [...left];
              next[i] = e.target.value;
              onChange(next, right, correctRightIndices);
            }}
            placeholder={`Left item ${i + 1}`}
          />
          <span>matches</span>
          <select
            value={correctRightIndices[i] ?? 0}
            onChange={(e) => {
              const next = [...correctRightIndices];
              next[i] = Number(e.target.value);
              onChange(left, right, next);
            }}
          >
            {right.map((r, ri) => (
              <option key={ri} value={ri}>
                {r || `Right item ${ri + 1}`}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={left.length <= 2}
            onClick={() => {
              onChange(
                left.filter((_, li) => li !== i),
                right,
                correctRightIndices.filter((_, li) => li !== i)
              );
            }}
          >
            x
          </button>
        </div>
      ))}
      <p className="hint">Right-hand items (what students match against):</p>
      {right.map((r, i) => (
        <div className="row wrap" key={i} style={{ marginBottom: 6 }}>
          <textarea
            rows={1}
            className="answer-input"
            value={r}
            onChange={(e) => {
              const next = [...right];
              next[i] = e.target.value;
              onChange(left, next, correctRightIndices);
            }}
            placeholder={`Right item ${i + 1}`}
          />
          <button
            type="button"
            disabled={right.length <= 2}
            onClick={() => onChange(left, right.filter((_, ri) => ri !== i), correctRightIndices)}
          >
            x
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...left, ""], [...right, ""], [...correctRightIndices, right.length])}
      >
        + pair
      </button>
    </div>
  );
}
