import { useState } from "react";
import { useNavigate } from "react-router-dom";
import CommitRevealDemo from "../components/CommitRevealDemo";
import CountUp from "../components/CountUp";
import Icon from "../components/Icon";
import Reveal from "../components/Reveal";
import {
  AccountabilityChart,
  StalledCasesChart,
  CostImpactChart,
  CumulativeBreachesChart,
} from "../components/TrendGraphs";
import "../components/TrendGraphs.css";
import { useRole } from "../role";
import "./Login.css";

type IconName = Parameters<typeof Icon>[0]["name"];
type Blurb = { icon: IconName; title: string; body: string };
type Tone = "accent" | "success" | "warning" | "danger";

// Each line pairs a traditional exam-system failure mode with the specific
// DecExam mechanism that closes it -- not new claims, just the hero-scale
// version of what's already substantiated in the Why-it-matters flow
// comparison and the trust table further down the page.
const HERO_HIGHLIGHTS: { icon: IconName; body: string }[] = [
  {
    icon: "fileX",
    body: "One leaked PDF ends a traditional exam. DecExam stays encrypted until every candidate unlocks it at once.",
  },
  {
    icon: "edit",
    body: "A quietly edited answer key is invisible -- until it's checked against a hash committed before day one.",
  },
  {
    icon: "shield",
    body: "No \"trust the office.\" Every score and certificate is independently verifiable, by anyone, forever.",
  },
];

type SourcedStat = { icon: IconName; value: number; suffix: string; label: string; source: string };

// Deliberately real, attributable organizations rather than an invented
// "N testing agencies worldwide" figure -- there's no register of testing
// agencies to count. These are anchors we can actually cite.
const SCALE_STATS: SourcedStat[] = [
  {
    icon: "shield",
    value: 2,
    suffix: "M+",
    label: "students assessed annually by Cambridge International, across 160 countries",
    source: "Cambridge International",
  },
  {
    icon: "activity",
    value: 25,
    suffix: "M+",
    label: "exam hours delivered annually by Prometric",
    source: "Prometric",
  },
  {
    icon: "grid",
    value: 8,
    suffix: "K+",
    label: "Prometric testing centers, across 180+ countries",
    source: "Prometric",
  },
];

// Sourced from a decade-plus investigation into India's own documented
// exam-fraud record (see citation below) -- deliberately NOT presented as
// global figures. There's no verified global count of exam candidates,
// testing agencies, or fraud losses; India is the one place this has
// actually been tracked systematically enough to cite.
const DOCUMENTED_STATS: SourcedStat[] = [
  {
    icon: "fileX",
    value: 220,
    suffix: "",
    label: "documented exam-fraud incidents in India, 2005-2026",
    source: "The Wire",
  },
  { icon: "users", value: 100, suffix: "M+", label: "students affected (~10 crore), across 21 states", source: "The Wire" },
  {
    icon: "alert",
    value: 70,
    suffix: "%",
    label: "of post-2015 cases are paper leaks, up from 32% before",
    source: "The Wire",
  },
];

const TRUST_ROWS: { label: string; traditional: string; decexam: string }[] = [
  {
    label: "Question paper",
    traditional: "Trust the organization's storage.",
    decexam: "Encrypted client-side; the key stays withheld until unlock.",
  },
  {
    label: "Answer key",
    traditional: "Trust that it wasn't quietly changed.",
    decexam: "Committed on-chain before the exam opens.",
  },
  {
    label: "Scoring",
    traditional: "Trust the organization's software.",
    decexam: "Deterministic, public program logic -- same rules, every candidate.",
  },
  {
    label: "Results",
    traditional: "Trust the organization's database.",
    decexam: "Recorded on-chain, independently readable by anyone.",
  },
  {
    label: "Certificate",
    traditional: "Trust the organization's verification portal.",
    decexam: "Verified by fetching the on-chain account directly.",
  },
];

const FLOW_STEPS: Blurb[] = [
  {
    icon: "plus",
    title: "Create",
    body: "The teacher authors the test -- by hand, or with AI-generated drafts from a topic or PDF, always reviewed before use -- and sets a signer threshold and schedule. The answer key's commitment goes on-chain immediately, before it could be changed unnoticed, even by the teacher.",
  },
  {
    icon: "users",
    title: "Register",
    body: "Students get a roll number -- their only credential. No wallet, no password, no signup friction; a whole class can be registered in one batched approval.",
  },
  {
    icon: "unlock",
    title: "Unlock",
    body: "Enough configured signers approve and the scheduled start time arrives -- only then does the exam window open, for every student at once.",
  },
  {
    icon: "edit",
    title: "Take & submit",
    body: "Students answer freely, in any order, revisiting and changing answers until they submit or the shared window closes -- whichever comes first.",
  },
  {
    icon: "check",
    title: "Reveal & verify",
    body: "After the window closes, the key is revealed and checked on-chain against its pre-exam commitment. Anyone can independently recompute the hash themselves and confirm nothing was swapped.",
  },
];

const GUARANTEES: (Blurb & { tone: Tone })[] = [
  {
    icon: "unlock",
    tone: "accent",
    title: "Commit-reveal answer key",
    body: "The key is hashed on-chain before the exam opens and only revealed after -- a pre-exam leak or a post-exam \"correction\" both become cryptographically detectable, not just procedurally forbidden.",
  },
  {
    icon: "bar",
    tone: "success",
    title: "Deterministic on-chain scoring",
    body: "Once the key is revealed, scoring runs as a public program instruction -- the same rules for every candidate, and the logic itself is auditable, not a black box inside someone's backend.",
  },
  {
    icon: "layers",
    tone: "warning",
    title: "Multi-signature approvals",
    body: "Unlocking the exam and revealing the answer key both require a configurable threshold of independent signers -- not one office's say-so.",
  },
  {
    icon: "activity",
    tone: "danger",
    title: "Public audit trail",
    body: "Every state change -- created, unlocked, revealed, certified -- is an on-chain event anyone can independently verify, not a private log only the authority can see.",
  },
];

// The traditional exam pipeline, with the specific vulnerability attached
// to the stage where it actually occurs -- a flow diagram, not prose, so
// the structural argument reads in one glance instead of six paragraphs.
const RISK_FLOW: { icon: IconName; stage: string; risk: string }[] = [
  { icon: "edit", stage: "Paper created", risk: "Fixed for weeks before use" },
  { icon: "route", stage: "Printed & shipped", risk: "Many hands, one leak" },
  { icon: "database", stage: "Stored centrally", risk: "No independent copy or proof" },
  { icon: "users", stage: "Exam administered", risk: "Low-oversight insider access" },
  { icon: "bar", stage: "Scored & published", risk: "Leaks surface too late" },
];

// The same five stages, but what DecExam actually does at each one -- real
// features already covered in detail in Guarantees above, re-shown here
// stage-by-stage so the contrast with RISK_FLOW is immediate, not implied.
const DECEXAM_FLOW: { icon: IconName; stage: string; mitigation: string }[] = [
  { icon: "unlock", stage: "Paper committed", mitigation: "Hash + key committed on-chain instantly" },
  { icon: "shield", stage: "Encrypted, not printed", mitigation: "No physical copy to intercept" },
  { icon: "database", stage: "Recorded on-chain", mitigation: "Public ledger, independently verifiable" },
  { icon: "layers", stage: "Multi-sig unlock", mitigation: "Threshold of signers, not one person" },
  { icon: "bar", stage: "Deterministic scoring", mitigation: "Public program logic, verifiable instantly" },
];

// Real, widely-reported cases -- not invented statistics -- chosen to span
// several countries and failure modes (a leaked paper, a captured testing
// body, a bribed proctor, an organized cheating ring), so the point isn't
// "one bad actor" but that centralization itself is the common thread.
const WHY_IT_MATTERS: Blurb[] = [
  {
    icon: "fileX",
    title: "Paper leaks, again and again",
    body: "Pakistan's own exam boards -- including NTS- and BISE-administered tests -- have repeatedly had to cancel and re-conduct papers after they leaked before the exam even started.",
  },
  {
    icon: "alert",
    title: "The Vyapam Scam -- India, 2013",
    body: "One of the largest exam-fraud investigations ever uncovered: thousands of fraudulent admissions and government-job placements traced back to a single centralized testing body.",
  },
  {
    icon: "eyeOff",
    title: "Operation Varsity Blues -- US, 2019",
    body: "A single consultant bribed proctors and coaches to fix SAT/ACT scores for wealthy families -- proof of how few people it actually takes to corrupt a centralized pipeline.",
  },
  {
    icon: "shield",
    title: "Gaokao cheating rings -- China",
    body: "Authorities now deploy signal jammers and drones at exam sites to stop hidden-earpiece cheating rings -- a cat-and-mouse game centralized exams keep losing.",
  },
];

function scrollToId(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

export default function Login() {
  const navigate = useNavigate();
  const { setRole } = useRole();
  const [activeStep, setActiveStep] = useState(0);
  const step = FLOW_STEPS[activeStep];

  const go = (role: "creator" | "taker", mode: "register" | "login") => {
    setRole(role);
    navigate(`/${mode}/${role}`);
  };

  return (
    <div className="landing">
      <nav className="landing-nav">
        <div className="landing-nav-inner">
          <span className="landing-logo">
            <span className="landing-logo-mark">D</span>DecExam
          </span>
          <div className="landing-nav-links">
            <button className="landing-nav-link" type="button" onClick={() => scrollToId("how-it-works")}>
              How it works
            </button>
            <button className="landing-nav-link" type="button" onClick={() => scrollToId("security")}>
              Security
            </button>
            <button className="landing-nav-link" type="button" onClick={() => scrollToId("why-it-matters")}>
              Why it matters
            </button>
          </div>
          <button className="landing-nav-cta" type="button" onClick={() => scrollToId("get-started")}>
            Get started
          </button>
        </div>
      </nav>

      <div className="landing-meta-strip">
        <span>Vol. 01 -- on-chain examinations</span>
        <span>Solana · tamper-evident · certified</span>
      </div>

      <header className="landing-hero">
        <div className="landing-hero-main">
          <div className="landing-hero-copy">
            <p className="landing-eyebrow">Examinations, without the trusted middleman</p>
            <h1 className="landing-headline">
              Exams you don't have to <span className="landing-headline-italic">trust.</span>
            </h1>
            <p className="landing-sub">
              Every question paper, answer key, score, and certificate -- proven, not promised. DecExam commits
              each one on Solana and makes it independently verifiable, without ever requiring students to know
              that.
            </p>
            <div className="landing-hero-actions">
              <button className="landing-btn-primary" onClick={() => scrollToId("get-started")}>
                Launch DecExam
              </button>
              <button className="landing-btn-outline" type="button" onClick={() => scrollToId("how-it-works")}>
                Explore how it works
              </button>
            </div>
          </div>

          <div className="landing-hero-highlights">
            {HERO_HIGHLIGHTS.map((h) => (
              <div className="landing-hero-highlight" key={h.body}>
                <span className="landing-hero-highlight-icon">
                  <Icon name={h.icon} size={15} />
                </span>
                <p>{h.body}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="landing-hero-subsections">
          <div className="landing-hero-subsection" id="how-it-works">
            <p className="landing-subheading">How it works</p>
            <p className="landing-section-desc">
              Five steps, start to finish. Click through each one to see what actually happens on-chain.
            </p>
            <div className="landing-tabs" role="tablist" aria-label="Exam lifecycle steps">
              {FLOW_STEPS.map((s, i) => (
                <button
                  key={s.title}
                  type="button"
                  role="tab"
                  aria-selected={activeStep === i}
                  className={`landing-tab ${activeStep === i ? "active" : ""}`}
                  onClick={() => setActiveStep(i)}
                >
                  <span className="landing-tab-num">{i + 1}</span>
                  {s.title}
                </button>
              ))}
            </div>
            <div className="landing-progress-track">
              <div
                className="landing-progress-fill"
                style={{ width: `${((activeStep + 1) / FLOW_STEPS.length) * 100}%` }}
              />
            </div>
            <div className="landing-detail" key={activeStep} role="tabpanel">
              <span className="landing-detail-icon">
                <Icon name={step.icon} size={20} />
              </span>
              <div>
                <p className="landing-detail-title">{step.title}</p>
                <p className="landing-detail-body">{step.body}</p>
              </div>
            </div>
          </div>

          <div className="landing-hero-subsection" id="demo">
            <p className="landing-subheading">Try it yourself</p>
            <p className="landing-section-desc">
              Don't trust it. Verify it. This runs the same SHA-256 commit-reveal DecExam uses for the real answer
              key -- entirely in your browser, right now. Commit an answer key, edit it, then reveal -- and watch
              tampering get caught.
            </p>
            <CommitRevealDemo />
          </div>
        </div>
      </header>

      <div className="landing-band landing-band-alt" id="by-the-numbers">
        <Reveal className="landing-section">
          <span className="landing-section-eyebrow">
            <Icon name="bar" size={14} /> By the numbers
          </span>
          <h2 className="landing-section-title">The examination system has a trust problem</h2>
          <p className="landing-section-desc">
            Cambridge International alone assesses close to two million students a year, in 160 countries.
            Prometric delivers exams to seven million more. At that scale, when something goes wrong, the evidence
            is usually controlled by the same institution the process is supposed to be checking.
          </p>

          <p className="landing-subheading">The scale</p>
          <div className="landing-stat-strip">
            {SCALE_STATS.map((s) => (
              <div className="landing-stat" key={s.label}>
                <span className="landing-stat-icon">
                  <Icon name={s.icon} size={18} />
                </span>
                <div>
                  <div className="landing-stat-value">
                    <CountUp to={s.value} suffix={s.suffix} />
                  </div>
                  <div className="landing-stat-label">{s.label}</div>
                  <div className="landing-stat-source">Source: {s.source}</div>
                </div>
              </div>
            ))}
          </div>

          <p className="landing-subheading">The documented problem -- India</p>
          <div className="landing-stat-strip">
            {DOCUMENTED_STATS.map((s) => (
              <div className="landing-stat" key={s.label}>
                <span className="landing-stat-icon">
                  <Icon name={s.icon} size={18} />
                </span>
                <div>
                  <div className="landing-stat-value">
                    <CountUp to={s.value} suffix={s.suffix} />
                  </div>
                  <div className="landing-stat-label">{s.label}</div>
                  <div className="landing-stat-source">Source: {s.source}</div>
                </div>
              </div>
            ))}
          </div>

          <p className="landing-subheading">The trend, and the accountability gap</p>
          <div className="landing-chart-grid">
            <CumulativeBreachesChart />
            <CostImpactChart />
            <StalledCasesChart />
            <AccountabilityChart />
          </div>
        </Reveal>
      </div>

      <div className="landing-band" id="why-it-matters">
        <Reveal className="landing-section">
          <span className="landing-section-eyebrow landing-section-eyebrow-danger">
            <Icon name="alert" size={14} /> Why it matters
          </span>
          <h2 className="landing-section-title">One point of control, one point of failure</h2>
          <p className="landing-section-desc">
            Every one of these made headlines -- not because incidents like them are rare, but because a single
            point of control (one office, one server, one insider) is exactly the failure mode a testing pipeline
            can't afford.
          </p>

          <p className="landing-subheading">It's happened around the world</p>
          <div className="landing-grid landing-grid-4">
            {WHY_IT_MATTERS.map((c) => (
              <div className="landing-grid-card" key={c.title}>
                <span className="landing-grid-card-icon landing-grid-card-icon-danger">
                  <Icon name={c.icon} size={18} />
                </span>
                <p className="landing-grid-card-title">{c.title}</p>
                <p className="landing-grid-card-body">{c.body}</p>
              </div>
            ))}
          </div>

          <p className="landing-subheading">Why this keeps happening</p>
          <div className="landing-flow-compare">
            <div>
              <p className="landing-flow-label landing-flow-label-risk">Traditional</p>
              <div className="landing-risk-flow">
                {RISK_FLOW.map((step) => (
                  <div className="landing-risk-flow-step" key={step.stage}>
                    <span className="landing-risk-flow-icon">
                      <Icon name={step.icon} size={17} />
                    </span>
                    <div>
                      <p className="landing-risk-flow-stage">{step.stage}</p>
                      <span className="landing-risk-flow-tag landing-risk-flow-tag-risk">
                        <Icon name="alert" size={11} />
                        {step.risk}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <p className="landing-flow-label landing-flow-label-ok">DecExam</p>
              <div className="landing-risk-flow">
                {DECEXAM_FLOW.map((step) => (
                  <div className="landing-risk-flow-step" key={step.stage}>
                    <span className="landing-risk-flow-icon">
                      <Icon name={step.icon} size={17} />
                    </span>
                    <div>
                      <p className="landing-risk-flow-stage">{step.stage}</p>
                      <span className="landing-risk-flow-tag landing-risk-flow-tag-ok">
                        <Icon name="check" size={11} />
                        {step.mitigation}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </Reveal>
      </div>

      <div className="landing-band landing-band-alt" id="trust">
        <Reveal className="landing-section">
          <span className="landing-section-eyebrow">
            <Icon name="eyeOff" size={14} /> The trust problem
          </span>
          <h2 className="landing-section-title">What are you actually trusting?</h2>
          <p className="landing-section-desc">
            It isn't about who runs the exam -- it's whether any of this can be independently checked, by anyone,
            without asking permission.
          </p>
          <div className="landing-trust-table">
            <div className="landing-trust-row landing-trust-header">
              <span>Capability</span>
              <span>Traditional system</span>
              <span>DecExam</span>
            </div>
            {TRUST_ROWS.map((r) => (
              <div className="landing-trust-row" key={r.label}>
                <span className="landing-trust-label">{r.label}</span>
                <span className="landing-trust-traditional">{r.traditional}</span>
                <span className="landing-trust-decexam">
                  <Icon name="check" size={13} />
                  {r.decexam}
                </span>
              </div>
            ))}
          </div>
        </Reveal>
      </div>

      <div className="landing-band" id="security">
        <Reveal className="landing-section">
          <span className="landing-section-eyebrow">
            <Icon name="shield" size={14} /> Security
          </span>
          <h2 className="landing-section-title">Security isn't a promise -- it's part of the protocol</h2>
          <p className="landing-section-desc">
            Each of these is a specific piece of the design, independently verifiable, not a policy anyone has to
            take on faith.
          </p>
          <div className="landing-grid landing-grid-4">
            {GUARANTEES.map((f) => (
              <div className="landing-grid-card" key={f.title}>
                <span className={`landing-grid-card-icon landing-grid-card-icon-${f.tone}`}>
                  <Icon name={f.icon} size={18} />
                </span>
                <p className="landing-grid-card-title">{f.title}</p>
                <p className="landing-grid-card-body">{f.body}</p>
              </div>
            ))}
          </div>
        </Reveal>
      </div>

      <div className="landing-band landing-band-alt" id="get-started">
        <Reveal className="landing-section">
          <div className="landing-two-col">
            <div>
              <span className="landing-section-eyebrow">
                <Icon name="award" size={14} /> Certificates
              </span>
              <h2 className="landing-section-title">A certificate that doesn't depend on the issuer's website</h2>
              <p className="landing-section-desc">
                Every certificate DecExam issues is a small on-chain record -- score, question count, and issue
                date -- fetchable directly from the chain. No wallet needed to check one: paste its address, or
                upload the downloaded certificate image, on the certificate page inside the app.
              </p>
              <div className="landing-hero-visual" style={{ justifyContent: "flex-start" }}>
                <div>
                  <div className="landing-cert-card">
                    <div className="landing-cert-head">
                      <span>DecExam · Certificate</span>
                      <span className="landing-cert-badge">
                        <Icon name="check" size={11} /> Verified on-chain
                      </span>
                    </div>
                    <p className="landing-cert-title">Advanced Cryptography -- Final</p>
                    <div className="landing-cert-grid">
                      <div>
                        <span className="landing-cert-label">Candidate</span>
                        <span className="landing-cert-value mono">7FH2...mGRx</span>
                      </div>
                      <div>
                        <span className="landing-cert-label">Score</span>
                        <span className="landing-cert-value">94 / 100</span>
                      </div>
                      <div>
                        <span className="landing-cert-label">Session</span>
                        <span className="landing-cert-value mono">9Kp1...v3Qz</span>
                      </div>
                      <div>
                        <span className="landing-cert-label">Issued</span>
                        <span className="landing-cert-value">2026-05-14</span>
                      </div>
                    </div>
                    <div className="landing-cert-divider" />
                    <p className="landing-cert-address mono">Certificate PDA: 3F9c...e21A</p>
                    <p className="landing-cert-tagline">Reproduce it yourself. It will match.</p>
                  </div>
                  <p className="landing-cert-caption">
                    Illustrative example -- every certificate DecExam issues follows this same on-chain shape.
                  </p>
                </div>
              </div>
            </div>

            <div>
              <span className="landing-section-eyebrow">
                <Icon name="check" size={14} /> Get started
              </span>
              <h2 className="landing-section-title">Build an exam people can verify</h2>
              <p className="landing-section-desc">
                Choose how you're using DecExam, and whether this is your first time.
              </p>
              <div className="landing-grid">
                <div className="landing-grid-card landing-role-card">
                  <span className="landing-role-card-icon">
                    <Icon name="edit" size={20} />
                  </span>
                  <h3>Test Creator</h3>
                  <p>Author sessions, manage the roster, and run the exam lifecycle. Needs a wallet.</p>
                  <div className="landing-role-actions">
                    <button className="landing-btn-primary landing-btn-sm" onClick={() => go("creator", "register")}>
                      Register
                    </button>
                    <button
                      className="landing-btn-outline landing-btn-sm"
                      type="button"
                      onClick={() => go("creator", "login")}
                    >
                      Login
                    </button>
                  </div>
                </div>

                <div className="landing-grid-card landing-role-card">
                  <span className="landing-role-card-icon">
                    <Icon name="users" size={20} />
                  </span>
                  <h3>Test Taker</h3>
                  <p>Register for a test and answer questions. No wallet, no password -- just your name.</p>
                  <div className="landing-role-actions">
                    <button className="landing-btn-primary landing-btn-sm" onClick={() => go("taker", "register")}>
                      Register
                    </button>
                    <button
                      className="landing-btn-outline landing-btn-sm"
                      type="button"
                      onClick={() => go("taker", "login")}
                    >
                      Login
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </Reveal>
      </div>

      <p className="landing-footer">DecExam -- a reference implementation of decentralized exam infrastructure on Solana.</p>
    </div>
  );
}
