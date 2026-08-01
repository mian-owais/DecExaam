import Icon from "./Icon";

export type Step = { key: string; label: string };

/** Horizontal lifecycle progress indicator -- `activeIndex` is the current step, everything before it reads as done. */
export default function Stepper({ steps, activeIndex }: { steps: Step[]; activeIndex: number }) {
  return (
    <ol className="stepper">
      {steps.map((step, i) => {
        const state = i < activeIndex ? "done" : i === activeIndex ? "active" : "upcoming";
        return (
          <li key={step.key} className={`stepper-step stepper-${state}`}>
            <span className="stepper-dot">{state === "done" ? <Icon name="check" size={13} /> : i + 1}</span>
            <span className="stepper-label">{step.label}</span>
            {i < steps.length - 1 && <span className="stepper-line" />}
          </li>
        );
      })}
    </ol>
  );
}
