import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import Icon from "./Icon";
import InfoTooltip from "./InfoTooltip";

type Stat = { label: string; value: string };

const FLOW_STEPS: { icon: "plus" | "shield" | "edit" | "check"; label: string }[] = [
  { icon: "plus", label: "Create" },
  { icon: "shield", label: "Secure" },
  { icon: "edit", label: "Take" },
  { icon: "check", label: "Verify" },
];

const TRUST_BADGES: { icon: "shield" | "check" | "layers"; label: string; tooltip: string }[] = [
  {
    icon: "shield",
    label: "Secure authentication",
    tooltip: "Sessions are protected end-to-end, whether you sign in with a password or a wallet.",
  },
  {
    icon: "check",
    label: "Verifiable records",
    tooltip: "Exam results and certificates can be independently verified on-chain by anyone, at any time.",
  },
  {
    icon: "layers",
    label: "Powered by Avalanche",
    tooltip: "DecExam's exam records live on the Avalanche blockchain -- fast and inexpensive to verify.",
  },
];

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
    <>
      <Link to="/login" className="auth-back-link">
        <Icon name="arrowRight" size={14} className="auth-back-link-icon" />
        Back to DecExam
      </Link>
      <div className="auth-shell">
        <div className="auth-branding">
          <div className="auth-branding-glow auth-branding-glow-1" />
          <div className="auth-branding-glow auth-branding-glow-2" />
          <div className="auth-branding-content">
            <span className="auth-branding-logo">
              <img src="/decexam-logo.png" alt="DecExam" className="auth-branding-logo-img" />
              DecExam
            </span>
            <span className="auth-branding-subtitle">Decentralized Examination Network</span>
            <span className="auth-branding-eyebrow">{eyebrow}</span>
            <p className="auth-branding-tagline">{tagline}</p>

            <ol className="auth-flow" aria-label="How DecExam works">
              {FLOW_STEPS.map((step, i) => (
                <li key={step.label} className="auth-flow-step">
                  <span className="auth-flow-node">
                    <Icon name={step.icon} size={14} />
                  </span>
                  <span className="auth-flow-label">{step.label}</span>
                  {i < FLOW_STEPS.length - 1 && <span className="auth-flow-connector" aria-hidden="true" />}
                </li>
              ))}
            </ol>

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

            <ul className="auth-trust-badges">
              {TRUST_BADGES.map((b) => (
                <li key={b.label}>
                  <Icon name={b.icon} size={13} />
                  <span>{b.label}</span>
                  <InfoTooltip label={b.tooltip} />
                </li>
              ))}
            </ul>
          </div>
        </div>
        <div className="auth-card-col">
          <div className="auth-card card">{children}</div>
        </div>
      </div>
    </>
  );
}
