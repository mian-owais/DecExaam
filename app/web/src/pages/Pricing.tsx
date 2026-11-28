import { useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import Icon from "../components/Icon";
import { FREE_MAX_TESTS, FREE_MAX_MCQS, FREE_MAX_STUDENTS, EXTENDED_MAX_MCQS, EXTENDED_PRICE_USD, MAX_SUPPORTED_MCQS } from "../pricingRules";
import "./Login.css";
import "./Pricing.css";

type IconName = Parameters<typeof Icon>[0]["name"];

type Plan = {
  name: string;
  tone: "success" | "accent";
  maxMcqs: number;
  price: number;
  icon: IconName;
  blurb: string;
  features: string[];
};

// The one paid tier, sourced from pricingRules.ts's numbers -- this card
// and the estimator below can never quietly drift apart on what
// "Extended" means, and neither can the backend's own enforcement, since
// both read the same constants. Free isn't a `Plan` here: it has no
// useCreatorAuth()-backed personalization on this page (see the Free card
// below for why), so it's simple enough to stay its own block of static
// JSX. Extended is admin-assigned (AdminCreators.tsx), not self-serve --
// this page is informational, not a checkout.
const EXTENDED_PLAN: Plan = {
  name: "Extended",
  tone: "accent",
  maxMcqs: EXTENDED_MAX_MCQS,
  price: EXTENDED_PRICE_USD,
  icon: "layers",
  blurb: "Built for a comprehensive midterm, final, or board-style examination.",
  features: [
    `Up to ${EXTENDED_MAX_MCQS} multiple-choice or true/false questions`,
    "Any number of students",
    "Encrypted question paper, unlockable only on schedule",
    "Automatic scoring and certificates",
    "Full on-chain audit trail, independently verifiable",
  ],
};

// Worked examples, spelled out exactly as pricing pages should be --
// derived from EXTENDED_PLAN rather than hand-typed, so the arithmetic
// can never silently disagree with the price above it.
const EXAMPLES: { students: number; plan: Plan }[] = [
  { students: 20, plan: EXTENDED_PLAN },
  { students: 50, plan: EXTENDED_PLAN },
  { students: 100, plan: EXTENDED_PLAN },
];

const MAX_STUDENTS = 100000;

/** Whole dollars stay whole ($2, $40); a fractional price gets cents ($1.50). */
function formatUsd(n: number): string {
  const digits = Number.isInteger(n) ? 0 : 2;
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

type CalcResult =
  | { ok: true; plan: Plan; students: number; mcqs: number; total: number }
  | { ok: false; message: string };

/** Estimates the cost of Extended for a given student/question count -- there's only one paid plan now, so this is a straight students × EXTENDED_PRICE_USD estimate, not a plan-picker. This is informational only: Extended is admin-assigned (AdminCreators.tsx), so this never actually starts a purchase. */
function calculatePrice(studentsRaw: string, mcqsRaw: string): CalcResult | null {
  if (!studentsRaw.trim() && !mcqsRaw.trim()) return null; // untouched -- show the empty state, not an error

  const students = Number(studentsRaw);
  const mcqs = Number(mcqsRaw);

  if (!studentsRaw.trim() || !Number.isFinite(students) || !Number.isInteger(students) || students < 1) {
    return { ok: false, message: "Enter a valid number of students (1 or more)." };
  }
  if (students > MAX_STUDENTS) {
    return { ok: false, message: `That's a large cohort -- for over ${MAX_STUDENTS.toLocaleString("en-US")} students, contact us directly for institutional pricing.` };
  }
  if (!mcqsRaw.trim() || !Number.isFinite(mcqs) || !Number.isInteger(mcqs) || mcqs < 1) {
    return { ok: false, message: `Enter the number of questions your test has (1-${MAX_SUPPORTED_MCQS}).` };
  }
  if (mcqs > MAX_SUPPORTED_MCQS) {
    return {
      ok: false,
      message: `${mcqs} questions isn't supported under the current pricing model -- the ceiling is ${MAX_SUPPORTED_MCQS} MCQs per test. Split it into two tests, or contact us about a custom plan.`,
    };
  }

  const plan = EXTENDED_PLAN;
  return { ok: true, plan, students, mcqs, total: plan.price * students };
}

export default function Pricing() {
  const [studentsInput, setStudentsInput] = useState("");
  const [mcqsInput, setMcqsInput] = useState("");
  const [calculating, setCalculating] = useState(false);
  const [result, setResult] = useState<CalcResult | null>(null);
  const studentsId = useId();
  const mcqsId = useId();

  // Debounced, mirroring AdminUsers.tsx's own 300ms search debounce --
  // the "Calculating..." state below isn't decorative padding on top of
  // instant arithmetic, it's the same real, already-established pattern
  // for "don't recompute on every keystroke, but don't make it feel
  // laggy either" that the rest of this app already uses for live input.
  useEffect(() => {
    setCalculating(true);
    const timer = window.setTimeout(() => {
      setResult(calculatePrice(studentsInput, mcqsInput));
      setCalculating(false);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [studentsInput, mcqsInput]);

  const exampleLine = useMemo(
    () => EXAMPLES.map((e) => `${e.students} students × ${formatUsd(e.plan.price)} = ${formatUsd(e.students * e.plan.price)}`),
    []
  );

  return (
    <div className="landing">
      <nav className="landing-nav">
        <div className="landing-nav-inner">
          <Link to="/login" className="landing-logo" style={{ textDecoration: "none" }}>
            <span className="landing-logo-mark">D</span>DecExam
          </Link>
          <Link to="/login" className="landing-btn-outline landing-btn-sm">
            Back to home
          </Link>
        </div>
      </nav>

      <div className="landing-band">
        <div className="landing-section">
          <span className="landing-section-eyebrow">
            <Icon name="award" size={14} /> Pricing
          </span>
          <h1 className="landing-section-title">Simple, transparent pricing</h1>
          <p className="landing-section-desc">
            Pay only for what you use -- per student, per test. No subscriptions, no seat licenses, no hidden fees.
          </p>
          <p className="pricing-hero-tagline">Start free. Upgrade when you need more questions, students, or tests.</p>

          {/* Plain auto-fit grid, not landing-grid-2col -- same responsive
              pattern this page's own "why it's simple" section already
              uses further down (3-up desktop, down to 1-up mobile), now
              that there are three cards instead of two. Free listed
              first: entry point, then the upgrade path, left to right. */}
          <div className="landing-grid pricing-cards">
            <div className="landing-grid-card landing-grid-card-warning pricing-card">
              <span className="landing-grid-card-icon landing-grid-card-icon-warning">
                <Icon name="zap" size={22} />
              </span>
              <h3 className="landing-grid-card-title">Free</h3>
              <p className="landing-grid-card-body pricing-card-blurb">
                Try DecExam with a real class before you commit to anything.
              </p>

              <div className="pricing-card-price">
                <span className="pricing-card-price-amount">$0</span>
              </div>
              <p className="pricing-card-cap">
                {FREE_MAX_TESTS} tests total &middot; up to {FREE_MAX_MCQS} MCQs &middot; up to {FREE_MAX_STUDENTS} students per test
              </p>

              <ul className="pricing-card-features">
                {[
                  `${FREE_MAX_TESTS} tests`,
                  `Up to ${FREE_MAX_MCQS} MCQs per test`,
                  `Up to ${FREE_MAX_STUDENTS} students per test`,
                  "Basic DecExam examination features",
                  "No payment required",
                ].map((f) => (
                  <li key={f}>
                    <Icon name="check" size={15} />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>

              <Link to="/create" className="landing-btn-primary pricing-card-cta">
                Start Free
              </Link>
            </div>

            <div className={`landing-grid-card landing-grid-card-${EXTENDED_PLAN.tone} pricing-card`}>
              <span className={`landing-grid-card-icon landing-grid-card-icon-${EXTENDED_PLAN.tone}`}>
                <Icon name={EXTENDED_PLAN.icon} size={22} />
              </span>
              <h3 className="landing-grid-card-title">{EXTENDED_PLAN.name}</h3>
              <p className="landing-grid-card-body pricing-card-blurb">{EXTENDED_PLAN.blurb}</p>

              <div className="pricing-card-price">
                <span className="pricing-card-price-amount">{formatUsd(EXTENDED_PLAN.price)}</span>
                <span className="pricing-card-price-unit">/ student</span>
              </div>
              <p className="pricing-card-cap">Up to {EXTENDED_PLAN.maxMcqs} MCQs per test</p>

              <ul className="pricing-card-features">
                {EXTENDED_PLAN.features.map((f) => (
                  <li key={f}>
                    <Icon name="check" size={15} />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>

              <p className="pricing-card-cta hint" style={{ margin: 0 }}>
                Ask an admin to enable Extended for your account.
              </p>
            </div>
          </div>
          <p className="pricing-per-test-note">
            <Icon name="info" size={14} /> The Extended plan is priced per student, per test -- register 20 students
            and pay for 20, register 200 and pay for 200. Nothing else to configure, and no charge for tests students
            don't sit. The Free plan never charges anything at all. Extended is enabled per account by an admin, not
            self-serve.
          </p>
        </div>
      </div>

      <div className="landing-band landing-band-alt">
        <div className="landing-section">
          <p className="landing-subheading landing-subheading-sentence">See it in practice</p>
          <h2 className="landing-section-title">The math, spelled out</h2>
          <p className="landing-section-desc">Every price on this page is exactly students &times; price per student. That's the whole formula.</p>

          <div className="landing-grid pricing-examples">
            {EXAMPLES.map((e, i) => (
              <div key={i} className="landing-grid-card pricing-example-card">
                <span className="pricing-example-students">{e.students} students</span>
                <span className={`pricing-example-plan pricing-example-plan-${e.plan.tone}`}>{e.plan.name} plan</span>
                <span className="pricing-example-formula">
                  {e.students} &times; {formatUsd(e.plan.price)}
                </span>
                <span className="pricing-example-total">{formatUsd(e.students * e.plan.price)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="landing-band">
        <div className="landing-section">
          <span className="landing-section-eyebrow">
            <Icon name="bar" size={14} /> Calculator
          </span>
          <h2 className="landing-section-title">Estimate the cost of Extended</h2>
          <p className="landing-section-desc">
            Enter your test's details below to see what Extended would cost -- updates as you type, no surprises.
          </p>

          <div className="pricing-calc">
            <div className="pricing-calc-inputs">
              <div className="pricing-calc-field">
                <label htmlFor={studentsId}>Number of students</label>
                <input
                  id={studentsId}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  placeholder="e.g. 50"
                  value={studentsInput}
                  onChange={(e) => setStudentsInput(e.target.value)}
                />
              </div>
              <div className="pricing-calc-field">
                <label htmlFor={mcqsId}>Number of MCQs in your test</label>
                <input
                  id={mcqsId}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={MAX_SUPPORTED_MCQS}
                  placeholder="e.g. 45"
                  value={mcqsInput}
                  onChange={(e) => setMcqsInput(e.target.value)}
                />
                <span className="pricing-calc-hint">up to {MAX_SUPPORTED_MCQS} = Extended &middot; over {MAX_SUPPORTED_MCQS} isn't supported yet</span>
              </div>
            </div>

            <div className="pricing-calc-result" role="status" aria-live="polite">
              {calculating ? (
                <p className="pricing-calc-placeholder">Calculating&hellip;</p>
              ) : result === null ? (
                <p className="pricing-calc-placeholder">Enter your test's details above to see the price.</p>
              ) : !result.ok ? (
                <p className="pricing-calc-error" role="alert">
                  <Icon name="alert" size={16} /> {result.message}
                </p>
              ) : (
                <>
                  <div className="pricing-calc-result-head">
                    <span className={`pricing-example-plan pricing-example-plan-${result.plan.tone}`}>{result.plan.name} plan</span>
                    <span className="pricing-calc-result-total">{formatUsd(result.total)}</span>
                  </div>
                  <p className="pricing-calc-result-formula">
                    {result.students} student{result.students === 1 ? "" : "s"} &times; {formatUsd(result.plan.price)} = {formatUsd(result.total)}
                  </p>
                  <p className="hint" style={{ margin: 0 }}>Ask an admin to enable Extended for your account.</p>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="landing-band landing-band-alt">
        <div className="landing-section">
          <span className="landing-section-eyebrow">
            <Icon name="zap" size={14} /> Why it's this simple
          </span>
          <h2 className="landing-section-title">Pricing that scales the way your exams do</h2>
          <p className="landing-section-desc">
            Organizers pay according to two numbers they already know: how many students, and how many questions.
          </p>

          <div className="landing-grid pricing-why">
            <div className="landing-grid-card">
              <span className="landing-grid-card-icon landing-grid-card-icon-success">
                <Icon name="check" size={22} />
              </span>
              <h3 className="landing-grid-card-title">Pay only for what you use</h3>
              <p className="landing-grid-card-body">
                No subscriptions, no per-seat licenses, no monthly minimum. A one-off 20-student quiz and a recurring
                exam program are both billed the same simple way.
              </p>
            </div>
            <div className="landing-grid-card">
              <span className="landing-grid-card-icon landing-grid-card-icon-accent">
                <Icon name="layers" size={22} />
              </span>
              <h3 className="landing-grid-card-title">Scales with you</h3>
              <p className="landing-grid-card-body">
                A 20-student classroom quiz and a 500-student recruitment test follow the exact same formula --
                students &times; price per student. Nothing changes shape as you grow.
              </p>
            </div>
            <div className="landing-grid-card">
              <span className="landing-grid-card-icon landing-grid-card-icon-warning">
                <Icon name="shield" size={22} />
              </span>
              <h3 className="landing-grid-card-title">No hidden fees</h3>
              <p className="landing-grid-card-body">
                The number you calculate above is the number you pay. No setup fees, no infrastructure costs, no
                surprise line items later.
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="landing-band pricing-cta-band">
        <div className="landing-section pricing-cta-section">
          <h2 className="landing-section-title">Ready to run your first test?</h2>
          <p className="landing-section-desc">{exampleLine[0]} -- see for yourself with the calculator above, then create your test.</p>
          <div className="row wrap" style={{ justifyContent: "center", gap: 12 }}>
            <Link to="/create" className="landing-btn-primary">
              Create a test
            </Link>
            <Link to="/guide?role=creator" className="landing-btn-outline">
              Read the Test Creator guide
            </Link>
          </div>
        </div>
      </div>

      <p className="landing-footer">DecExam — a reference implementation of decentralized exam infrastructure on Avalanche.</p>
    </div>
  );
}
