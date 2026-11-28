import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import CostEstimatorDemo from "../components/CostEstimatorDemo";
import CountUp from "../components/CountUp";
import Icon from "../components/Icon";
import Reveal from "../components/Reveal";
import ChartPlaceholder from "../components/ChartPlaceholder";
import "../components/TrendGraphs.css";
import { useRole } from "../role";
import "./Login.css";

// Recharts is ~300 KB of the landing page's bundle and every chart that
// uses it sits below the fold, so none of it is needed to paint the hero
// -- the first and often only thing a visitor actually sees. Loading it
// lazily lets the copy render on its own, with the charts filling in as
// the reader scrolls down to them.
//
// All five resolve through one `trendGraphs()` factory so they share a
// single chunk and a single request: the first chart to mount pulls it,
// the other four resolve straight from the module cache.
const trendGraphs = () => import("../components/TrendGraphs");
const AccountabilityChart = lazy(() => trendGraphs().then((m) => ({ default: m.AccountabilityChart })));
const StalledCasesChart = lazy(() => trendGraphs().then((m) => ({ default: m.StalledCasesChart })));
const TestingFeeChart = lazy(() => trendGraphs().then((m) => ({ default: m.TestingFeeChart })));
const CostImpactChart = lazy(() => trendGraphs().then((m) => ({ default: m.CostImpactChart })));
const CumulativeBreachesChart = lazy(() => trendGraphs().then((m) => ({ default: m.CumulativeBreachesChart })));

type IconName = Parameters<typeof Icon>[0]["name"];
type Blurb = { icon: IconName; title: string; body?: string };
type Tone = "accent" | "success" | "warning" | "danger";

// Four short badges -- qualitative, protocol-level claims (not adoption
// numbers; there's no honest figure to put here yet). Deliberately limited
// to things a visitor could in principle verify themselves (tamper-evidence,
// verifiability, permissionless checking, no single point of failure); the
// UX-level features (multi-sig, no wallet needed) are covered where they're
// explained in full: "How it works" and the Security grid below.
const TRUST_METRICS: { icon: IconName; label: string; body: string }[] = [
  { icon: "shield", label: "Tamper-evident", body: "Exam records" },
  { icon: "check", label: "Verifiable", body: "Results and certificates" },
  { icon: "unlock", label: "Permissionless", body: "Anyone can check, anytime" },
  { icon: "layers", label: "Decentralized", body: "No single point of failure" },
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
    label: "documented exam-fraud incidents in India, 2005–2026",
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

// The one canonical "traditional vs DecExam" comparison on the page --
// five concrete on-chain trust surfaces, not a generic pipeline stage.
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
    decexam: "Deterministic, public contract logic — same rules, every candidate.",
  },
  {
    label: "Results",
    traditional: "Trust the organization's database.",
    decexam: "Recorded on-chain, independently readable by anyone.",
  },
  {
    label: "Certificate",
    traditional: "Trust the organization's verification portal.",
    decexam: "Verified by reading the on-chain record directly.",
  },
];

const FLOW_STEPS: Blurb[] = [
  {
    icon: "plus",
    title: "Create",
    body: "The teacher authors the test — by hand, or with AI-generated drafts from a topic or PDF, always reviewed before use — and sets a signer threshold and schedule. The answer key's commitment goes on-chain immediately, before it could be changed unnoticed, even by the teacher.",
  },
  {
    icon: "users",
    title: "Register",
    body: "Students get a roll number — their only credential. No wallet, no password, no signup friction; a whole class can be registered in a few batched transactions.",
  },
  {
    icon: "unlock",
    title: "Unlock",
    body: "Enough configured signers approve and the scheduled start time arrives — only then does the exam window open, for every student at once.",
  },
  {
    icon: "edit",
    title: "Take & submit",
    body: "Students answer freely, in any order, revisiting and changing answers until they submit or the shared window closes — whichever comes first.",
  },
  {
    icon: "check",
    title: "Reveal & verify",
    body: "After the window closes, the key is revealed and checked on-chain against its pre-exam commitment. Anyone can independently recompute the hash themselves and confirm nothing was swapped.",
  },
];

const GUARANTEES: Blurb[] = [
  {
    icon: "unlock",
    title: "Commit-reveal answer key",
  },
  {
    icon: "bar",
    title: "Deterministic on-chain scoring",
  },
  {
    icon: "layers",
    title: "Multi-signature approvals",
  },
  {
    icon: "activity",
    title: "Public audit trail",
  },
  {
    icon: "shield",
    title: "Independently verifiable certificates",
  },
  {
    icon: "zap",
    title: "AI-assisted question drafting",
  },
];

// Picked from a longer standard list of root causes of exam fraud --
// these 6, specifically, because each one maps to an actual DecExam
// mechanism below, not just a general "blockchain is more secure"
// gesture. Deliberately leaves out ones DecExam doesn't really solve
// (candidate impersonation, physical security, cheating during the exam
// itself) rather than overclaiming.
const ROOT_CAUSES: Blurb[] = [
  {
    icon: "database",
    title: "Centralized Control",
  },
  {
    icon: "fileX",
    title: "Question Paper Leakage",
  },
  {
    icon: "edit",
    title: "Data Tampering",
  },
  {
    icon: "eyeOff",
    title: "Lack of Transparency",
  },
  {
    icon: "activity",
    title: "Lack of Accountability",
  },
  {
    icon: "users",
    title: "Poor Segregation of Duties",
  },
];

type NewsItem = {
  headline: string;
  date: string;
  body: string;
  byline: string;
  readTime: string;
  region: string;
  icon: IconName;
  tone: Tone;
  photo: string;
};

// Real, widely-reported incidents (India, the US, Nigeria, Pakistan),
// told as a rotating "breaking news" clip -- a single frozen headline
// undersold how often this actually happens. Byline names are
// illustrative (this is a design mockup, not scraped journalism), the
// incidents and figures are not. `photo` is a generic, thematically
// related stock photo (Pexels license -- free for commercial use, no
// attribution required) -- none of them are an actual photo of the
// specific real incident they sit next to, so none imply that.
const BREAKING_NEWS_ITEMS: NewsItem[] = [
  {
    headline: "Paper leaks tarnish exam transparency",
    date: "May 25, 2026",
    body: "Peshawar's leaked matric papers have left students, parents, and educators questioning the system's credibility.",
    byline: "Wisal Yousafzai",
    readTime: "2 min read",
    region: "Peshawar, Pakistan",
    icon: "fileX",
    tone: "danger",
    photo: "/news/pakistan-leak.jpg",
  },
  {
    headline: "NEET paper leaks before exam even starts",
    date: "May 5, 2024",
    body: "India's medical entrance exam paper surfaced on Telegram hours before candidates sat down to write it.",
    byline: "Anjali Rao",
    readTime: "2 min read",
    region: "India",
    icon: "fileX",
    tone: "danger",
    photo: "/news/india-neet.jpg",
  },
  {
    headline: "JEE Main paper sold for lakhs online",
    date: "Apr 2023",
    body: "Engineering entrance exam questions changed hands for ₹5–10 lakh before the test even began.",
    byline: "Rohan Mehta",
    readTime: "3 min read",
    region: "India",
    icon: "wallet",
    tone: "warning",
    photo: "/news/jee-main.jpg",
  },
  {
    headline: "Vyapam scam exposes exam-fraud network",
    date: "2013",
    body: "Thousands of fraudulent admissions and government-job placements traced back to a single testing body.",
    byline: "Priya Nair",
    readTime: "4 min read",
    region: "Madhya Pradesh, India",
    icon: "route",
    tone: "accent",
    photo: "/news/vyapam.jpg",
  },
  {
    headline: "Admissions bribery scheme unravels in US",
    date: "Mar 2019",
    body: "One consultant bribed proctors and coaches to fix SAT/ACT scores for wealthy families nationwide.",
    byline: "Daniel Cho",
    readTime: "3 min read",
    region: "United States",
    icon: "alert",
    tone: "warning",
    photo: "/news/us-admissions.jpg",
  },
  {
    headline: "WAEC officials caught altering results",
    date: "2021",
    body: "An investigation found examination-board staff in Nigeria changing scores after papers were already marked.",
    byline: "Ngozi Eze",
    readTime: "2 min read",
    region: "Nigeria",
    icon: "edit",
    tone: "danger",
    photo: "/news/waec-nigeria.jpg",
  },
];

function BreakingNewsCard() {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = setInterval(() => setIndex((i) => (i + 1) % BREAKING_NEWS_ITEMS.length), 5000);
    return () => clearInterval(id);
  }, []);

  const item = BREAKING_NEWS_ITEMS[index];

  return (
    <div className="landing-news-card" role="group" aria-label="Recent exam-fraud incidents, rotating every few seconds">
      <div className={`landing-news-image landing-news-image-${item.tone}`} key={`image-${index}`} aria-hidden="true">
        <img src={item.photo} alt="" className="landing-news-image-photo" />
        <span className={`landing-news-image-icon landing-news-image-icon-${item.tone}`}>
          <Icon name={item.icon} size={15} />
        </span>
        <span className="landing-news-image-tag">{item.region}</span>
      </div>
      <span className="landing-news-masthead">Breaking news</span>
      <span className="landing-news-date">{item.date}</span>
      <p className="landing-news-headline" key={`headline-${index}`}>
        {item.headline}
      </p>
      <p className="landing-news-body">{item.body}</p>
      <p className="landing-news-byline">
        {item.byline} · {item.date} · {item.readTime}
      </p>
      <div className="landing-news-dots" aria-hidden="true">
        {BREAKING_NEWS_ITEMS.map((n, i) => (
          <span key={n.headline} className={`landing-news-dot ${i === index ? "active" : ""}`} />
        ))}
      </div>
    </div>
  );
}

function scrollToId(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

/** Shared renderer for every icon-labeled card grid on this page (Security's
 *  guarantees, Why-it-matters' incidents) -- same card shape, only the
 *  data and each item's icon-tone differ. */
function BlurbGrid<T extends Blurb>({
  items,
  gridClassName,
  iconTone,
}: {
  items: T[];
  gridClassName: string;
  iconTone: (item: T) => Tone;
}) {
  return (
    <div className={gridClassName}>
      {items.map((item) => (
        <div className={`landing-grid-card landing-grid-card-${iconTone(item)}`} key={item.title}>
          <span className={`landing-grid-card-icon landing-grid-card-icon-${iconTone(item)}`}>
            <Icon name={item.icon} size={20} />
          </span>
          <p className="landing-grid-card-title">{item.title}</p>
          {item.body && <p className="landing-grid-card-body">{item.body}</p>}
        </div>
      ))}
    </div>
  );
}

/** Shared renderer for both sourced-stat strips (scale, documented problem). */
function StatStrip({ stats }: { stats: SourcedStat[] }) {
  return (
    <div className="landing-stat-strip">
      {stats.map((s) => (
        <div className="landing-stat" key={s.label}>
          <span className="landing-stat-icon">
            <Icon name={s.icon} size={20} />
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
  );
}

export default function Login() {
  const navigate = useNavigate();
  const { setRole } = useRole();
  const [activeStep, setActiveStep] = useState(0);
  const step = FLOW_STEPS[activeStep];

  // Register/Login now genuinely differ per role: a creator's "Register"
  // jumps straight into building a new test, while "Login" goes to the
  // existing connect-wallet gateway (view your tests / open one by pubkey).
  // A taker's "Register" creates the newer self-service student account;
  // "Login" signs into that same account -- separate from the older
  // teacher-registers-you + name/roll-number flow (TakerLogin.tsx), which is still
  // reachable from the student-login page for students using that instead.
  const go = (role: "creator" | "taker") => {
    setRole(role);
    navigate(`/login/${role}`);
  };

  const goRegister = (role: "creator" | "taker") => {
    setRole(role);
    navigate(role === "creator" ? "/create" : "/student/register");
  };

  const goLogin = (role: "creator" | "taker") => {
    if (role === "taker") {
      setRole("taker");
      navigate("/student/login");
      return;
    }
    go(role);
  };

  return (
    <div className="landing">
      <nav className="landing-nav">
        <div className="landing-nav-inner">
          <div className="landing-logo">
            <img src="/decexam-logo.png" alt="DecExam" className="landing-logo-img" />
          </div>
          <div className="landing-nav-links">
            <button className="landing-nav-link" type="button" onClick={() => navigate("/blog")}>
              Blog
            </button>
            <button className="landing-nav-link" type="button" onClick={() => navigate("/guide")}>
              Guide
            </button>
            <button className="landing-nav-link" type="button" onClick={() => navigate("/pricing")}>
              Pricing
            </button>
          </div>
          <button className="landing-nav-cta" type="button" onClick={() => scrollToId("get-started")}>
            Get started
          </button>
        </div>
      </nav>

      {/*
        Carries the horizontal-overflow containment that used to sit on
        `.landing` itself (see the comment on `.landing-body` in
        Login.css) -- everything in the page *except* the nav, so the
        nav's new `position: sticky` isn't neutralized by an
        overflow-hidden ancestor sitting between it and the real
        viewport.
      */}
      <div className="landing-body">
      <div className="landing-meta-strip">
        <span className="landing-meta-strip-sentence">Vol. 01 — on-chain examinations</span>
        <span className="landing-meta-strip-sentence">Avalanche · tamper-evident · verifiable</span>
      </div>

      <header className="landing-hero">
        <div className="landing-hero-window">
          <div style={{ textAlign: "center", marginBottom: "16px" }}>
            <h1 className="landing-headline" style={{ fontSize: "clamp(2.5rem, 5vw, 4rem)" }}>
              Exams you don't have to <span className="landing-headline-italic">TRUST</span>
            </h1>
          </div>

          <div className="landing-hero-main">
            <div className="landing-hero-left">
              <h2 className="landing-column-title">Why?</h2>
              <div className="landing-hero-image-new">
                <BreakingNewsCard />
              </div>
            </div>

            <div className="landing-hero-right">
              <h2 className="landing-column-title">What DecExam Provides:</h2>
              <p className="landing-eyebrow landing-eyebrow-sentence">Examinations, without the trusted centralized testing agency</p>
              <p className="landing-sub" style={{ marginBottom: "24px" }}>
                Every question paper, answer key, score, and certificate — proven, not promised. DecExam commits
                each one on Avalanche and makes it independently verifiable, without ever requiring students to know
                that.
              </p>
              <div className="landing-hero-highlights">
                {TRUST_METRICS.map((m) => (
                  <div className="landing-hero-highlight" key={m.label}>
                    <span className="landing-hero-highlight-icon">
                      <Icon name={m.icon} size={17} />
                    </span>
                    <div>
                      <p className="landing-hero-highlight-label">{m.label}</p>
                      <p className="landing-hero-highlight-body">{m.body}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="landing-hero-actions-centered">
            <button className="landing-btn-primary" onClick={() => scrollToId("get-started")}>
              Launch DecExam
            </button>
          </div>
        </div>
      </header>

      <div className="landing-band" id="how-it-works">
        <Reveal className="landing-section">
          <span className="landing-section-eyebrow">
            <Icon name="route" size={14} /> How it works
          </span>
          <h2 className="landing-section-title">Five steps, start to finish</h2>
          <p className="landing-section-desc">Click through each one to see what actually happens on-chain.</p>
          <div className="landing-tabpanel-group">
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
                <Icon name={step.icon} size={22} />
              </span>
              <div>
                <p className="landing-detail-title">{step.title}</p>
                <p className="landing-detail-body">{step.body}</p>
              </div>
            </div>
          </div>
        </Reveal>
      </div>

        <div className="landing-hero-subsections">
          {/* Left Column */}
          <div className="landing-hero-subsection" style={{ display: 'flex', flexDirection: 'column', gap: '48px' }}>
            <div className="landing-hero-chart" id="testing-fee">
              <Suspense fallback={<ChartPlaceholder height={520} />}>
                <TestingFeeChart />
              </Suspense>
            </div>

          </div>

          {/* Right Column */}
          <div className="landing-hero-subsection" style={{ display: 'flex', flexDirection: 'column', gap: '48px' }}>
            <div id="cost-estimate">
              <CostEstimatorDemo />
            </div>


          </div>
        </div>

      <div className="landing-band landing-band-alt">
        <div className="landing-two-col">
          <div id="why-it-matters">
            <Reveal className="landing-section landing-section-stretch" style={{ margin: 0, padding: 0, maxWidth: '100%' }}>
              <span className="landing-section-eyebrow landing-section-eyebrow-danger">
                <Icon name="alert" size={14} /> Root causes
              </span>
              <h2 className="landing-section-title">Where exam fraud actually comes from</h2>

              <BlurbGrid items={ROOT_CAUSES} gridClassName="landing-grid landing-grid-4" iconTone={() => "danger"} />
            </Reveal>
          </div>

          <div id="security">
            <Reveal className="landing-section landing-section-stretch" style={{ margin: 0, padding: 0, maxWidth: '100%' }}>
              <span className="landing-section-eyebrow">
                <Icon name="shield" size={14} /> Security
              </span>
              <h2 className="landing-section-title">Security isn't a promise — it's part of the protocol</h2>
           
              {/* Was per-item tones (f.tone) -- but with Root causes right next
                  door as a flat "danger" red, a mixed set here meant some
                  Security cards accidentally matched Root causes' color
                  instead of reading as its own column. One flat "success"
                  green instead: problems are red, what DecExam does about
                  them is green, consistently, card for card. */}
              <BlurbGrid items={GUARANTEES} gridClassName="landing-grid landing-grid-2col" iconTone={() => "success"} />
            </Reveal>
          </div>
        </div>
      </div>

      <div className="landing-band" id="trust">
        <Reveal className="landing-section">
          <span className="landing-section-eyebrow">
            <Icon name="eyeOff" size={14} /> Trust
          </span>
          <h2 className="landing-section-title">What you're actually trusting</h2>
          <p className="landing-section-desc">
            What matters is whether any of this can be independently checked, by anyone, without asking permission.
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

      <div className="landing-band" id="by-the-numbers">
        <Reveal className="landing-section">
          <span className="landing-section-eyebrow">
            <Icon name="bar" size={14} /> By the numbers
          </span>
          <h2 className="landing-section-title">This isn't a hypothetical problem</h2>
          <p className="landing-section-desc">
            At the scale modern testing operates — millions of students, worldwide — when something goes wrong,
            the evidence is usually controlled by the same institution the process is supposed to be checking.
          </p>

          <p className="landing-subheading">The scale</p>
          <StatStrip stats={SCALE_STATS} />

          <p className="landing-subheading landing-subheading-sentence">The documented problem — India</p>
          <StatStrip stats={DOCUMENTED_STATS} />

          <p className="landing-subheading">The trend, and the accountability gap</p>
          {/* One boundary around all four rather than four separate ones:
              they share a chunk, so they become ready simultaneously, and
              four independently-popping placeholders would read as the
              page glitching rather than as a section loading. */}
          <div className="landing-chart-grid">
            <Suspense
              fallback={
                <>
                  <ChartPlaceholder />
                  <ChartPlaceholder />
                  <ChartPlaceholder />
                  <ChartPlaceholder />
                </>
              }
            >
              <CumulativeBreachesChart />
              <CostImpactChart />
              <StalledCasesChart />
              <AccountabilityChart />
            </Suspense>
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
              <div className="landing-hero-visual" style={{ justifyContent: "flex-start" }}>
                <div>
                  <div className="landing-cert-card">
                    <div className="landing-cert-head">
                      <span>DecExam · Certificate</span>
                      <span className="landing-cert-badge">
                        <Icon name="check" size={11} /> Verified on-chain
                      </span>
                    </div>
                    <p className="landing-cert-title">Advanced Cryptography — Final</p>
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
                        <span className="landing-cert-label">Test</span>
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
                    Illustrative example — every certificate DecExam issues follows this same on-chain shape.
                  </p>
                </div>
              </div>
            </div>

            <div>
              <span className="landing-section-eyebrow">
                <Icon name="check" size={14} /> Get started
              </span>
              <h2 className="landing-section-title">Build an exam people can verify</h2>
              <p className="landing-section-desc">Choose how you're using DecExam.</p>
              <div className="landing-grid">
                <div className="landing-grid-card landing-role-card">
                  <span className="landing-role-card-icon">
                    <Icon name="edit" size={22} />
                  </span>
                  <h3>Test Creator</h3>
                  <p className="landing-grid-card-body">
                    Author tests, manage the roster, and run the exam lifecycle. Needs a wallet.
                  </p>
                  {/* Admin/Editor accounts (studentAuth.tsx's AccountRole)
                      are email+password, the same account system as an
                      ordinary candidate -- but neither role is a "test
                      taker" in spirit, so surfacing this only under that
                      card left them with no obviously-right place to log
                      in. Reuses goLogin("taker") verbatim: same
                      setRole("taker")+navigate("/student/login") that
                      button already does, just a second, better-labelled
                      way to reach it. Sits above Register/Login (not
                      below the guide link) so it reads as an alternative
                      to those two buttons, not an afterthought. Same
                      landing-btn-outline/landing-btn-sm styling as "Join
                      a test" on the Test Taker card one column over --
                      both cards' extra option reads as one consistent
                      control now, not a text link on one side and a
                      button on the other. */}
                  <button type="button" className="landing-btn-outline landing-btn-sm" onClick={() => goLogin("taker")}>
                    Editor
                  </button>
                  <div className="landing-role-actions">
                    <button className="landing-btn-primary landing-btn-sm" onClick={() => goRegister("creator")}>
                      Register
                    </button>
                    <button className="landing-btn-outline landing-btn-sm" onClick={() => goLogin("creator")}>
                      Login
                    </button>
                  </div>
                  <Link to="/guide?role=creator" className="landing-role-guide-link">
                    Need help? Read the Test Creator guide
                  </Link>
                </div>

                <div className="landing-grid-card landing-role-card">
                  <span className="landing-role-card-icon">
                    <Icon name="users" size={22} />
                  </span>
                  <h3>Test Taker</h3>
                  <p className="landing-grid-card-body">
                    Create a student account to browse and request tests yourself -- or, if a teacher already
                    registered you, log in with just your name and roll number instead. No wallet either way.
                  </p>
                  {/* Same landing-btn-outline/landing-btn-sm styling as
                      Login below, and as the Creator card's "Admin or
                      Editor?" button one column over -- one consistent
                      control language for every "extra option" slot on
                      this page. setRole("taker") first, same reason
                      goLogin("taker") already does it: /login/taker sits
                      behind RequireRole (App.tsx), which bounces
                      role===null straight back to /login -- navigating
                      there directly would silently fail for exactly the
                      visitor this button is for. */}
                  <button
                    type="button"
                    className="landing-btn-outline landing-btn-sm"
                    onClick={() => {
                      setRole("taker");
                      navigate("/login/taker");
                    }}
                  >
                    Find my test
                  </button>
                  <div className="landing-role-actions">
                    <button className="landing-btn-primary landing-btn-sm" onClick={() => goRegister("taker")}>
                      Register
                    </button>
                    <button className="landing-btn-outline landing-btn-sm" onClick={() => goLogin("taker")}>
                      Login
                    </button>
                  </div>
                  <Link to="/guide?role=taker" className="landing-role-guide-link">
                    Need help? Read the Test Taker guide
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </Reveal>
      </div>

      <p className="landing-footer">DecExam — a reference implementation of decentralized exam infrastructure on Avalanche.</p>
      </div>
    </div>
  );
}
