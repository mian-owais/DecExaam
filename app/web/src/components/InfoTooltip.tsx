import { useId } from "react";
import Icon from "./Icon";

/**
 * A small info-icon button that reveals an explanatory bubble on hover or
 * keyboard focus (CSS-only, :hover/:focus-visible -- no JS positioning
 * library). aria-describedby links the two so a screen reader announces
 * the explanation the same way a sighted hover would reveal it.
 */
export default function InfoTooltip({ label }: { label: string }) {
  const id = useId();
  return (
    <span className="info-tooltip">
      <button type="button" className="info-tooltip-trigger" aria-describedby={id}>
        <Icon name="info" size={13} />
      </button>
      <span role="tooltip" id={id} className="info-tooltip-bubble">
        {label}
      </span>
    </span>
  );
}
