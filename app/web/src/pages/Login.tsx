import { useState } from "react";
import { useNavigate } from "react-router-dom";
import CountUp from "../components/CountUp";
import Icon from "../components/Icon";
import Reveal from "../components/Reveal";
import { useRole } from "../role";

type IconName = Parameters<typeof Icon>[0]["name"];
type Blurb = { icon: IconName; title: string; body: string };
type Tone = "accent" | "success" | "warning" | "danger";

const HERO_BENEFITS = [
  "No wallet needed for students",
  "Answer key hashed on-chain before the exam opens",
  "Certificates verifiable on-chain, independent of DecExam itself",
];

// Real, verifiable facts about the program itself -- not adoption/usage
// numbers, since this is a reference implementation, not a service with
// real deployed users to cite.
const STATS: { icon: IconName; value: number; suffix: string; label: string }[] = [
  { icon: "grid", value: 13, suffix: "", label: "on-chain program instructions" },
  { icon: "activity", value: 8, suffix: "", label: "on-chain event types emitted" },
  { icon: "edit", value: 5, suffix: "", label: "question types supported" },
  { icon: "check", value: 100, suffix: "%", label: "deterministic, on-chain scoring" },
];

const FLOW_STEPS: Blurb[] = [
  {
    icon: "plus",
    title: "Create",
    body: "The teacher authors the test and sets a signer threshold and schedule. The answer key's commitment goes on-chain immediately -- long before anyone, including the teacher's own future self, could plausibly change it unnoticed.",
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

const FEATURES: (Blurb & { tone: Tone })[] = [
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

// Real, widely-reported cases -- not invented statistics -- chosen to span
// several countries and failure modes (a leaked paper, a captured testing
// body, a bribed proctor, an organized cheating ring), so the point isn't
// "one bad actor" but that centralization itself is the common thread.
const CRISIS_CASES: Blurb[] = [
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

export default function Login() {
  const navigate = useNavigate();
  const { setRole } = useRole();
  const [highlightedRole, setHighlightedRole] = useState<"creator" | "taker" | null>(null);
  const [activeStep, setActiveStep] = useState(0);
  const step = FLOW_STEPS[activeStep];

  const go = (role: "creator" | "taker", mode: "register" | "login") => {
    setRole(role);
    navigate(`/${mode}/${role}`);
  };

  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <p className="hero-eyebrow">Decentralized Examination</p>
          <h2>
            Exams, run <span className="hero-highlight">on-chain.</span>
          </h2>
          <p>
            Author multi-type tests with a hash-committed answer key, run them with zero wallet friction for
            students, and score immediately and deterministically once the key is revealed.
          </p>
          <ul className="hero-benefits">
            {HERO_BENEFITS.map((b) => (
              <li className="hero-benefit" key={b}>
                <span className="hero-benefit-icon">
                  <Icon name="check" size={12} />
                </span>
                {b}
              </li>
            ))}
          </ul>
          <div className="hero-role-toggle" role="group" aria-label="Highlight your role below">
            <button
              type="button"
              className={`hero-role-pill ${highlightedRole === "creator" ? "active" : ""}`}
              onClick={() => setHighlightedRole((r) => (r === "creator" ? null : "creator"))}
            >
              I'm a teacher
            </button>
            <button
              type="button"
              className={`hero-role-pill ${highlightedRole === "taker" ? "active" : ""}`}
              onClick={() => setHighlightedRole((r) => (r === "taker" ? null : "taker"))}
            >
              I'm a student
            </button>
          </div>
          <p className="hint" style={{ marginTop: 10 }}>
            Choose how you're using DecExam, and whether this is your first time.
          </p>
        </div>

        <div className="home-top-row">
          <section className={`card role-card ${highlightedRole === "creator" ? "role-card-highlight" : ""}`}>
            <span className="role-card-icon">
              <Icon name="edit" size={20} />
            </span>
            <h2>Test Creator</h2>
            <p className="hint">Author sessions, manage the roster, and run the exam lifecycle. Needs a wallet.</p>
            <div className="row wrap">
              <button type="button" onClick={() => go("creator", "register")}>
                Register
              </button>
              <button type="button" onClick={() => go("creator", "login")}>
                Login
              </button>
            </div>
          </section>

          <section className={`card role-card ${highlightedRole === "taker" ? "role-card-highlight" : ""}`}>
            <span className="role-card-icon">
              <Icon name="users" size={20} />
            </span>
            <h2>Test Taker</h2>
            <p className="hint">
              Register for a test and answer questions. No wallet, no password -- just your name.
            </p>
            <div className="row wrap">
              <button type="button" onClick={() => go("taker", "register")}>
                Register
              </button>
              <button type="button" onClick={() => go("taker", "login")}>
                Login
              </button>
            </div>
          </section>
        </div>
      </section>

      <Reveal>
        <section className="stat-strip-section">
          <div className="stat-strip">
            {STATS.map((s) => (
              <div className="stat-strip-item" key={s.label}>
                <span className="stat-strip-icon">
                  <Icon name={s.icon} size={18} />
                </span>
                <div>
                  <div className="stat-strip-value">
                    <CountUp to={s.value} suffix={s.suffix} />
                  </div>
                  <div className="stat-strip-label">{s.label}</div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </Reveal>

      <Reveal>
        <section className="flow-section">
          <div className="section-heading">
            <span className="section-eyebrow">
              <Icon name="activity" size={14} /> How it works
            </span>
            <h2>Five steps, start to finish</h2>
            <p>Click through each one to see what actually happens on-chain.</p>
          </div>
          <div className="flow-tabs" role="tablist" aria-label="Exam lifecycle steps">
            {FLOW_STEPS.map((s, i) => (
              <button
                key={s.title}
                type="button"
                role="tab"
                aria-selected={activeStep === i}
                className={`flow-tab ${activeStep === i ? "active" : ""}`}
                onClick={() => setActiveStep(i)}
              >
                <span className="flow-tab-num">{i + 1}</span>
                {s.title}
              </button>
            ))}
          </div>
          <div className="flow-progress-track">
            <div className="flow-progress-fill" style={{ width: `${((activeStep + 1) / FLOW_STEPS.length) * 100}%` }} />
          </div>
          <div className="flow-detail" key={activeStep} role="tabpanel">
            <span className="flow-detail-icon">
              <Icon name={step.icon} size={20} />
            </span>
            <div>
              <p className="flow-detail-title">{step.title}</p>
              <p className="flow-detail-body">{step.body}</p>
            </div>
          </div>
        </section>
      </Reveal>

      <Reveal>
        <section className="feature-section">
          <div className="section-heading">
            <span className="section-eyebrow">
              <Icon name="shield" size={14} /> What makes it trustworthy
            </span>
            <h2>Not a promise -- a mechanism</h2>
            <p>
              Each of these is a specific piece of the design, independently verifiable, not a policy anyone has to
              take on faith.
            </p>
          </div>
          <div className="feature-grid">
            {FEATURES.map((f) => (
              <div className="feature-card" key={f.title}>
                <span className={`feature-card-icon feature-card-icon-${f.tone}`}>
                  <Icon name={f.icon} size={18} />
                </span>
                <p className="feature-card-title">{f.title}</p>
                <p className="feature-card-body">{f.body}</p>
              </div>
            ))}
          </div>
        </section>
      </Reveal>

      <Reveal>
        <section className="crisis-section">
          <div className="section-heading">
            <span className="section-eyebrow section-eyebrow-danger">
              <Icon name="alert" size={14} /> Why this exists
            </span>
            <h2>Centralized exams keep failing the same way</h2>
            <p>
              Every one of these made headlines -- not because incidents like them are rare, but because a single
              point of control (one office, one server, one insider) is exactly the failure mode a testing pipeline
              can't afford.
            </p>
          </div>
          <div className="crisis-grid">
            {CRISIS_CASES.map((c) => (
              <div className="crisis-card" key={c.title}>
                <span className="crisis-card-icon">
                  <Icon name={c.icon} size={18} />
                </span>
                <p className="crisis-card-title">{c.title}</p>
                <p className="crisis-card-body">{c.body}</p>
              </div>
            ))}
          </div>
        </section>
      </Reveal>

      <Reveal>
        <section className="cta-band">
          <h2>Ready to run a tamper-evident exam?</h2>
          <p>
            No servers to trust and no committee to take on faith -- just a program anyone can read and an answer
            key anyone can verify.
          </p>
          <div className="cta-band-actions">
            <button onClick={() => go("creator", "register")}>
              Get started as a teacher <Icon name="arrowRight" size={15} />
            </button>
            <button type="button" onClick={() => go("taker", "register")}>
              Get started as a student
            </button>
          </div>
        </section>
      </Reveal>

      <p className="landing-footer">DecExam -- a reference implementation of decentralized exam infrastructure on Solana.</p>
    </>
  );
}
