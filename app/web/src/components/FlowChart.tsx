import { useRef, useState } from "react";

export type FlowStep = { title: string; caption: string; img: string };

export default function FlowChart({ items }: { items: FlowStep[] }) {
  const [active, setActive] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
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
            {item.title}
          </button>
        ))}
      </div>
      <div className="landing-flow-preview">
        <div className="landing-flow-preview-scroll">
          <button
            type="button"
            className="landing-flow-preview-trigger"
            onClick={() => dialogRef.current?.showModal()}
            aria-label={`Enlarge screenshot: ${current.title}`}
          >
            <img src={current.img} alt={current.title} />
          </button>
        </div>
        <p className="landing-flow-caption">{current.caption}</p>
      </div>
      <dialog
        ref={dialogRef}
        className="landing-flow-lightbox"
        onClick={(e) => {
          if (e.target === dialogRef.current) dialogRef.current?.close();
        }}
      >
        <img src={current.img} alt={current.title} />
      </dialog>
    </div>
  );
}
