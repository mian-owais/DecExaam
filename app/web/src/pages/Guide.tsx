import { Link, useSearchParams } from "react-router-dom";
import Icon from "../components/Icon";
import FlowChart, { type FlowStep } from "../components/FlowChart";
import "./Login.css";

type IconName = Parameters<typeof Icon>[0]["name"];
type Role = "creator" | "taker";
type Step = { icon: IconName; title: string; body: string };

// Grounded in the app's actual current flow (field order in
// CreateSession.tsx, RegisterStudents.tsx's funding behavior, TakeTest.tsx's
// integrity rules, Layout.tsx's sidebar) -- not aspirational copy.
const CREATOR_STEPS: Step[] = [
  {
    icon: "wallet",
    title: "1. Set up a Solana wallet",
    body:
      "Desktop: install the Phantom browser extension from phantom.app, then create or import a wallet and switch its network to Devnet. Mobile: install the Phantom app from your app store, then open DecExam's link from inside Phantom's own built-in browser (tap the compass icon in the app) -- a regular mobile browser tab can't talk to a wallet app directly. Either way, fund the wallet with devnet SOL (a \"Get devnet SOL\" link appears in the sidebar once connected).",
  },
  {
    icon: "unlock",
    title: "2. Connect your wallet",
    body: "Choose \"Test Creator\" and click \"Select Wallet\" -- approve the connection in Phantom. Your connected wallet becomes the authority on every session you create.",
  },
  {
    icon: "plus",
    title: "3. Create a session",
    body:
      "Give it a name, paste the pubkey(s) of everyone who needs to sign off on unlocking it (or add your own wallet as one), set how many of them must approve (the threshold), then pick a scheduled start time and duration.",
  },
  {
    icon: "edit",
    title: "4. Add questions",
    body:
      "Multiple-choice and true/false are DecExam's only question types. Add them by hand, or generate a first draft from a topic or an uploaded PDF using your own free Gemini API key -- always shown for review before anything is saved. The page shows a live estimated on-chain cost as you add questions.",
  },
  {
    icon: "check",
    title: "5. Initialize the session",
    body: "This encrypts and uploads the question paper, commits the answer key's hash on-chain, and creates the session -- all in one signature.",
  },
  {
    icon: "users",
    title: "6. Register students",
    body:
      "Paste names and CNICs directly or upload a CSV. This also funds each student's exam wallet from your own connected wallet -- students never need a wallet, password, or signup of their own.",
  },
  {
    icon: "layers",
    title: "7. Collect approvals, then unlock",
    body: "Once enough signers have approved and the scheduled start time arrives, unlock the session -- this is also when the question paper's decryption key is revealed on-chain.",
  },
  {
    icon: "clock",
    title: "8. Let the exam run",
    body: "Students take the test during the scheduled window. You can watch registration and approval progress from the session dashboard at any time.",
  },
  {
    icon: "shield",
    title: "9. End the examination",
    body: "Once the exam window closes, end the test -- this locks the session so no further answers can be submitted.",
  },
  {
    icon: "award",
    title: "10. Finalize",
    body:
      "One action reveals the answer key on-chain, scores every submission, and issues certificates. It's safe to re-run -- anything already done is skipped.",
  },
  {
    icon: "grid",
    title: "11. Find your sessions later",
    body: "\"Your sessions\" in the sidebar lists every session your connected wallet has created, with live registration and certificate counts.",
  },
];

const TAKER_STEPS: Step[] = [
  {
    icon: "users",
    title: "1. Get registered",
    body: "Your teacher registers you with your exact name and CNIC before the exam. There's nothing to install and no wallet or signup of your own -- just make sure they have your details right.",
  },
  {
    icon: "unlock",
    title: "2. Log in",
    body: "Choose \"Test Taker\" and enter the exact same name and CNIC you were registered with. You'll go straight to your test -- no session link or roll number to remember.",
  },
  {
    icon: "edit",
    title: "3. Take the exam",
    body:
      "The exam opens in fullscreen, which is required. Answer multiple-choice/true-false questions and use \"Save answer\" or \"Save all\" to save your progress. Leaving the tab, exiting fullscreen, copying content, or printing the page all count as integrity violations -- three of them auto-submits your test.",
  },
  {
    icon: "check",
    title: "4. Submit",
    body: "Submit when you're done, or the exam auto-submits on its own once the scheduled duration runs out.",
  },
  {
    icon: "award",
    title: "5. Check your results and certificate",
    body: "Log in again later with the same name and CNIC to see your score and certificate, once your teacher has finalized the session.",
  },
];

// Real screenshots of the live app, captured against a real devnet session --
// not mockups. Each caption describes what's actually on screen.
const CREATOR_FLOW: FlowStep[] = [
  {
    title: "Create session",
    caption:
      "Name, signers, threshold, schedule, and duration up top; questions (typed by hand or AI-drafted) and the live cost estimate below, ending in one \"Initialize session\" signature.",
    img: "/guide/g-creator-1-create.png",
  },
  {
    title: "Register students",
    caption:
      "Paste or upload a roster -- each registration also funds that student's exam wallet from yours. Registered students get \"take test\" and \"results\" links right away.",
    img: "/guide/g-creator-2-register.png",
  },
  {
    title: "Track & unlock",
    caption:
      "The session dashboard: live registration/submission/approval counts, the exam-window countdown, per-signer approval status, and the current \"Next required action\".",
    img: "/guide/g-creator-3-dashboard.png",
  },
];

const TAKER_FLOW: FlowStep[] = [
  {
    title: "Log in",
    caption: "Enter the exact name and CNIC your teacher registered you with -- no session link or roll number to remember.",
    img: "/guide/g-taker-1-login.png",
  },
  {
    title: "Fullscreen gate",
    caption:
      "The exam won't start until you enter fullscreen. The integrity rules are shown upfront, before the clock starts.",
    img: "/guide/g-taker-2-exam.png",
  },
  {
    title: "Results",
    caption:
      "Once your teacher finalizes the session, log back in with the same name and CNIC -- the page independently re-derives the answer key's commitment hash and confirms it matches what was locked in at session creation.",
    img: "/guide/g-taker-3-results.png",
  },
  {
    title: "Certificate",
    caption: "A certificate is issued alongside your score, tied to the session and your registration on-chain.",
    img: "/guide/g-taker-4-certificate.png",
  },
];

const ROLE_LABEL: Record<Role, string> = { creator: "Test Creator", taker: "Test Taker" };

export default function Guide() {
  const [searchParams, setSearchParams] = useSearchParams();
  const roleParam = searchParams.get("role");
  const role: Role = roleParam === "taker" ? "taker" : "creator";
  const steps = role === "creator" ? CREATOR_STEPS : TAKER_STEPS;
  const flow = role === "creator" ? CREATOR_FLOW : TAKER_FLOW;

  const setRole = (r: Role) => setSearchParams({ role: r });

  return (
    <div className="landing">
      <nav className="landing-nav">
        <div className="landing-nav-inner">
          <Link to="/" className="landing-logo" style={{ textDecoration: "none" }}>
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
            <Icon name="route" size={14} /> Guide
          </span>
          <h1 className="landing-section-title">How to use DecExam</h1>
          <p className="landing-section-desc">Pick your role, then follow the steps below.</p>

          <div className="landing-tabs" role="tablist" aria-label="Choose your role">
            {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
              <button
                key={r}
                type="button"
                role="tab"
                aria-selected={role === r}
                className={`landing-tab ${role === r ? "active" : ""}`}
                onClick={() => setRole(r)}
              >
                {ROLE_LABEL[r]}
              </button>
            ))}
          </div>

          <div className="guide-columns">
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {steps.map((s) => (
                <div className="landing-detail" key={s.title}>
                  <span className="landing-detail-icon">
                    <Icon name={s.icon} size={20} />
                  </span>
                  <div>
                    <p className="landing-detail-title">{s.title}</p>
                    <p className="landing-detail-body">{s.body}</p>
                  </div>
                </div>
              ))}
            </div>

            <div className="guide-flow-col">
              <p className="landing-subheading landing-subheading-sentence">See it in action</p>
              <FlowChart items={flow} key={role} />
            </div>
          </div>

          {role === "taker" && (
            <p className="landing-section-desc" style={{ marginTop: 18 }}>
              Not sure if you're registered? <Link to="/join">Browse open tests instead</Link>.
            </p>
          )}
        </div>
      </div>

      <p className="landing-footer">DecExam — a reference implementation of decentralized exam infrastructure on Solana.</p>
    </div>
  );
}
