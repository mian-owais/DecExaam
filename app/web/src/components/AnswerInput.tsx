import { Question, RawAnswer } from "../questionTypes";

export default function AnswerInput({
  question,
  answer,
  onChange,
  disabled,
}: {
  question: Question;
  answer: RawAnswer;
  onChange: (a: RawAnswer) => void;
  disabled: boolean;
}) {
  if (question.type === "mcq" && answer.type === "mcq") {
    return (
      <div>
        {question.options.map((opt, i) => (
          <label key={i} className="row" style={{ marginBottom: 6 }}>
            <input
              type="radio"
              disabled={disabled}
              checked={answer.selectedOptionIndex === i}
              onChange={() => onChange({ type: "mcq", selectedOptionIndex: i })}
            />
            {opt}
          </label>
        ))}
      </div>
    );
  }

  if (question.type === "trueFalse" && answer.type === "trueFalse") {
    return (
      <div className="row wrap">
        <label className="row">
          <input
            type="radio"
            disabled={disabled}
            checked={answer.value === true}
            onChange={() => onChange({ type: "trueFalse", value: true })}
          />{" "}
          True
        </label>
        <label className="row">
          <input
            type="radio"
            disabled={disabled}
            checked={answer.value === false}
            onChange={() => onChange({ type: "trueFalse", value: false })}
          />{" "}
          False
        </label>
      </div>
    );
  }

  if (question.type === "blank" && answer.type === "blank") {
    return (
      <input
        disabled={disabled}
        value={answer.text}
        onChange={(e) => onChange({ type: "blank", text: e.target.value })}
        placeholder="your answer"
      />
    );
  }

  if (question.type === "matching" && answer.type === "matching") {
    return (
      <div>
        {question.left.map((l, i) => (
          <div className="row wrap" key={i} style={{ marginBottom: 6 }}>
            <span style={{ minWidth: 120 }}>{l}</span>
            <span>matches</span>
            <select
              disabled={disabled}
              value={answer.rightIndices[i] ?? -1}
              onChange={(e) => {
                const next = [...answer.rightIndices];
                next[i] = Number(e.target.value);
                onChange({ type: "matching", rightIndices: next });
              }}
            >
              <option value={-1}>-- choose --</option>
              {question.right.map((r, ri) => (
                <option key={ri} value={ri}>
                  {r}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
    );
  }

  return null;
}
