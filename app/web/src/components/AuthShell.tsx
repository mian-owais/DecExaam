import type { ReactNode } from "react";
import Icon from "./Icon";

type Stat = { label: string; value: string };

/**
 * Split-screen shell for the three login entry points (CreatorLogin.tsx,
 * StudentLogin.tsx, TakerLogin.tsx) -- a dark branding panel (reusing the
 * sidebar's own --nav-bg, not a new page-specific dark theme) paired with
 * the existing light card content, unchanged. No new auth methods, no new
 * roles -- purely a presentation wrapper around what's already there.
 */
export default function AuthShell({
  eyebrow,
  tagline,
  stats,
  children,
}: {
  eyebrow: string;
  tagline: string;
  stats: Stat[];
  children: ReactNode;
}) {
  return (
    <div className="auth-shell">
      <div className="auth-branding">
        <div className="auth-branding-glow auth-branding-glow-1" />
        <div className="auth-branding-glow auth-branding-glow-2" />
        <div className="auth-branding-content">
          <span className="auth-branding-logo">
            <img src="/decexam-logo.png" alt="DecExam" className="auth-branding-logo-img" />
            DecExam
          </span>
          <span className="auth-branding-eyebrow">{eyebrow}</span>
          <p className="auth-branding-tagline">{tagline}</p>
          <ul className="auth-branding-stats">
            {stats.map((s) => (
              <li key={s.label}>
                <Icon name="shield" size={14} />
                <span>
                  <strong>{s.value}</strong> {s.label}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="auth-card-col">
        <div className="auth-card card">{children}</div>
      </div>
    </div>
  );
}
