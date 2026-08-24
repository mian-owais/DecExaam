import { useState } from "react";

export type FlowStep = { title: string; caption: string; img: string };

export default function FlowChart({ items }: { items: FlowStep[] }) {
  const [active, setActive] = useState(0);
  const current = items[active];

  return (
    <div className="landing-flowchart">
      <div className="landing-flow-tabs" role="tablist" aria-label="Screens in this flow">
        {items.map((item, i) => (
          <button
            key={item.title}
            type="button"
            role="tab"
            aria-selected={active === i}
            className={`landing-flow-tab ${active === i ? "active" : ""}`}
            onClick={() => setActive(i)}
          >
            <span className="landing-flow-tab-num">{i + 1}</span>
            {item.title}
          </button>
        ))}
      </div>
      <div className="landing-flow-preview">
        <div className="landing-flow-preview-scroll">
          <img src={current.img} alt={current.title} />
        </div>
        <p className="landing-flow-caption">{current.caption}</p>
      </div>
    </div>
  );
}
