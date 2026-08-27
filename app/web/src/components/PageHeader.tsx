import type { ReactNode } from "react";

/** Title + optional description + right-aligned actions -- generalizes the
 *  card-header-row pattern (added for the Results page) into a real
 *  component so every page's header reads consistently. */
export default function PageHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div className="card-header-row">
        <h2>{title}</h2>
        {actions && <div className="page-header-actions">{actions}</div>}
      </div>
      {description && <p className="hint">{description}</p>}
    </div>
  );
}
