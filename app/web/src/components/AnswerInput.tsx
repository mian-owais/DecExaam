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
          <label key={i} className="row exam-answer-option" style={{ marginBottom: 6 }}>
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
        <label className="row exam-answer-option">
          <input
            type="radio"
            disabled={disabled}
            checked={answer.value === true}
            onChange={() => onChange({ type: "trueFalse", value: true })}
          />{" "}
          True
        </label>
        <label className="row exam-answer-option">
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

  return null;
}
