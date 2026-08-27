import type { ReactNode } from "react";

/** Shared shell for both test-discovery surfaces (StudentDashboard.tsx's
 *  self-service listing grid and JoinSession.tsx's direct-registration
 *  picker) -- same card, different footer action per page's own flow. */
export default function TestCard({
  title,
  badge,
  meta,
  description,
  eligibility,
  footer,
}: {
  title: ReactNode;
  badge?: ReactNode;
  meta: ReactNode[];
  description?: string;
  eligibility?: string;
  footer: ReactNode;
}) {
  return (
    <div className="test-card hoverable">
      <div className="test-card-title-row">
        <strong>{title}</strong>
        {badge}
      </div>
      {meta.length > 0 && (
        <div className="test-card-meta">
          {meta.map((m, i) => (
            <span key={i}>{m}</span>
          ))}
        </div>
      )}
      {description && <p className="test-card-desc">{description}</p>}
      {eligibility && <p className="test-card-desc">Eligibility: {eligibility}</p>}
      <div className="test-card-footer">{footer}</div>
    </div>
  );
}
