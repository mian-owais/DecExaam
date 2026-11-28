import { Link, useSearchParams } from "react-router-dom";
import Icon from "../components/Icon";
import FlowChart, { type FlowStep } from "../components/FlowChart";
import "./Login.css";

type IconName = Parameters<typeof Icon>[0]["name"];
type Role = "creator" | "taker";
type Step = { icon: IconName; title: string; body: string };

// Grounded in the app's actual current flow (field order in
// CreateSession.tsx, RegisterStudents.tsx's batching/funding behavior,
// TeacherRegistrationRequests.tsx's MAX_BATCH, StudentRegister.tsx's actual
// signup fields, TakeTest.tsx's integrity rules, Layout.tsx's sidebar) --
// not aspirational copy. Re-check it against those files when they change:
// this page went stale once already by describing teacher-entered rosters
// as the only way a student can be registered, long after self-service
// join requests shipped.
const CREATOR_STEPS: Step[] = [
  {
    icon: "wallet",
    title: "1. Set up an Avalanche wallet",
    body:
      "Desktop: install the MetaMask (metamask.io) or Core (core.app) browser extension, then create or import a wallet. Mobile: install the MetaMask or Core app from your app store, then open DecExam's link from inside the wallet app's own built-in browser -- a regular mobile browser tab can't talk to a wallet app directly. Either way you don't have to pick the network by hand: connecting switches the wallet to Avalanche's Fuji testnet, adding it first if the wallet has never seen it. Fund the wallet with test AVAX to pay for gas (a \"Get test AVAX\" link appears in the sidebar once connected).",
  },
  {
    icon: "unlock",
    title: "2. Connect your wallet",
    body: "Choose \"Test Creator\" and click \"Connect Wallet\" -- approve the connection in MetaMask or Core. Your connected wallet becomes the authority on every test you create, and pays the gas for it.",
  },
  {
    icon: "plus",
    title: "3. Create a test",
    body:
      "Give it a name, paste the wallet address(es) of everyone who needs to sign off on unlocking it (or add your own wallet as one), set how many of them must approve (the threshold), then pick a scheduled start time and duration.",
  },
  {
    icon: "edit",
    title: "4. Add questions",
    body:
      "Multiple-choice and true/false are DecExam's only question types. Add either by hand, or generate a first draft of multiple-choice questions from a topic or an uploaded PDF using a free AI provider -- sign in to OpenRouter in one click, or paste your own free Gemini key. Drafts are always shown for review before anything is saved. True/false questions are yours to write.",
  },
  {
    icon: "check",
    title: "5. Initialize the test",
    body: "This encrypts and uploads the question paper, commits the answer key's hash on-chain, and creates the test -- all in one transaction, with one wallet approval.",
  },
  {
    icon: "users",
    title: "6. Register students",
    body:
      "Paste names and roll numbers directly or upload a CSV -- hundreds at once. The page shows the total AVAX needed before you commit. A class goes through 30 students per transaction, with one wallet approval for each transaction. Registering also funds each student's exam wallet from your own with the gas they need, so students taking the test never need a wallet of their own; whatever a student doesn't use is sent back to your wallet when they submit.",
  },
  {
    icon: "shield",
    title: "7. If a batch doesn't finish",
    body:
      "Clicking Register again is always safe: anyone already registered is skipped rather than added twice. Students who didn't make it stay in the list so you can retry just those, and if you close the tab mid-batch the page offers to resume the remainder. Note that registration closes for good once a test has ended.",
  },
  {
    icon: "layers",
    title: "8. Approve students who asked to join",
    body:
      "Students can also find your test themselves and request a place. \"Registration requests\" in the sidebar lists them with the details they signed up with -- search, filter, and tick the ones you want, then approve up to 100 at a time. Approving registers them on-chain exactly as if you had entered them yourself.",
  },
  {
    icon: "layers",
    title: "9. Collect approvals, then unlock",
    body: "Once enough signers have approved and the scheduled start time arrives, unlock the test -- this is also when the question paper's decryption key is revealed on-chain.",
  },
  {
    icon: "clock",
    title: "10. Let the exam run",
    body: "Students take the test during the scheduled window. You can watch registration and approval progress from the test dashboard at any time.",
  },
  {
    icon: "shield",
    title: "11. End the examination",
    body: "Once the exam window closes, end the test -- this locks the test so no further answers can be submitted.",
  },
  {
    icon: "award",
    title: "12. Finalize",
    body:
      "One action reveals the answer key on-chain, scores every submission, and issues certificates. It's safe to re-run -- anything already done is skipped.",
  },
  {
    icon: "grid",
    title: "13. Find your tests later",
    body: "\"Your tests\" in the sidebar lists every test your connected wallet has created, with live registration and certificate counts.",
  },
];

const TAKER_STEPS: Step[] = [
  {
    icon: "users",
    title: "1. Get registered -- two ways",
    body:
      "Either your teacher registers you directly with your exact name and ID number, or you sign up yourself and ask to join. If your teacher is handling it, there is nothing for you to do but make sure they have your details right. Either way you never need a crypto wallet, and never pay anything.",
  },
  {
    icon: "plus",
    title: "2. Signing up yourself (optional)",
    body:
      "Choose \"Test Taker\", then \"Create a student account\". You'll give your name, guardian's name, country, institution, ID type and number, email, mobile, and a password -- the details a teacher needs to confirm you're the right person.",
  },
  {
    icon: "route",
    title: "3. Find your test and request a place",
    body:
      "From your student dashboard you can browse tests that are currently open and request to join one. Check the details you're sending, submit the request, then wait -- your dashboard shows each request's status, and you can cancel one while it's still pending. You're only registered once a teacher approves it; approved requests turn into a direct \"take test\" link right there in the list.",
  },
  {
    icon: "unlock",
    title: "4. Log in on exam day",
    body:
      "Choose \"Test Taker\" and enter the exact same name and ID number you were registered with -- no test link or roll number to remember. If you signed up yourself, your student dashboard links straight to your next test instead.",
  },
  {
    icon: "edit",
    title: "5. Take the exam",
    body:
      "The exam opens in fullscreen, which is required. Answer multiple-choice/true-false questions and use \"Save answer\" or \"Save all\" to save your progress. Leaving the tab, exiting fullscreen, copying content, or printing the page all count as integrity violations -- three of them auto-submits your test.",
  },
  {
    icon: "check",
    title: "6. Submit",
    body: "Submit when you're done, or the exam auto-submits on its own once the scheduled duration runs out.",
  },
  {
    icon: "award",
    title: "7. Check your results and certificate",
    body: "Log in again later with the same name and ID number to see your score and certificate, once your teacher has finalized the test.",
  },
];

// Real screenshots of the live app, captured against a real test-network session --
// not mockups. Each caption describes what's actually on screen.
const CREATOR_FLOW: FlowStep[] = [
  {
    title: "Create test",
    caption:
      "Name, signers, threshold, schedule, and duration up top; questions (typed by hand or AI-drafted) and the live cost estimate below, ending in one \"Initialize test\" signature.",
    img: "/guide/g-creator-1-create.png",
  },
  {
    title: "Register students",
    caption:
      "Paste or upload a roster of any size -- one wallet approval covers the whole batch, and each registration also funds that student's exam wallet from yours. Registered students get \"take test\" and \"results\" links right away.",
    img: "/guide/g-creator-2-register.png",
  },
  {
    title: "Track & unlock",
    caption:
      "The test dashboard: live registration/submission/approval counts, the exam-window countdown, per-signer approval status, and the current \"Next required action\".",
    img: "/guide/g-creator-3-dashboard.png",
  },
];

const TAKER_FLOW: FlowStep[] = [
  {
    title: "Log in",
    caption: "Enter the exact name and ID number you were registered with -- no test link or roll number to remember. Students who signed up themselves can jump straight in from their own dashboard.",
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
      "Once your teacher finalizes the test, log back in with the same name and roll number -- the page independently re-derives the answer key's commitment hash and confirms it matches what was locked in at test creation.",
    img: "/guide/g-taker-3-results.png",
  },
  {
    title: "Certificate",
    caption: "A certificate is issued alongside your score, tied to the test and your registration on-chain.",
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

      <p className="landing-footer">DecExam — a reference implementation of decentralized exam infrastructure on Avalanche.</p>
    </div>
  );
}
